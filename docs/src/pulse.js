// The onset envelopes in this module use analysis frames (~5 ms).
// The externally visible grid always uses seconds.
import { bestPhase, tripleCycle } from './tempo.js';

const clamp = x => Math.max(0, Math.min(x, 1));
const beatWeights = [0.36, 0.34, 0.1, 0.2];

function mean(signal, before, after) {
  const out = new Float32Array(signal.length);
  let acc = 0;
  for (let i = -after; i < signal.length; i++) {
    acc += (signal[i + after] || 0) - (signal[i - before - 1] || 0);
    if (i >= 0) out[i] = acc / (before + after + 1);
  }
  return out;
}

// A measured bass peak trails its attack. Backtrack through the rise and
// compensate for the longer group delay of the low band. A treble burst
// can contain several short peaks separated by a few quieter frames.
function rises(x, low, floor) {
  const band = mean(x, low ? 2 : 1, low ? 3 : 1);
  const ref = Math.max(floor, band.slice().sort()[Math.floor(x.length * 0.996)]);
  const before = mean(band, low ? 17 : 12, 0);
  const attacks = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const base = before[i - (low ? 7 : 3)] || 0;
    const score = (band[i] - 0.92 * base) / ref;
    attacks[i] = clamp((score - 0.10) * 1.15);
  }
  const markers = [];
  const reach = low ? 16 : 10;
  for (let i = 0; i < attacks.length; i++) {
    const strength = attacks[i];
    if (strength < 0.095) continue;
    let peak = true;
    for (let j = i - reach; j <= i + reach; j++) {
      if (attacks[j] > strength || (j < i && attacks[j] === strength)) { peak = false; break; }
    }
    if (!peak) continue;
    let onset = i;
    while (onset > 0 && i - onset < (low ? 15 : 12)) {
      if (attacks[onset - 1] > strength * (low ? 0.23 : 0.12)) onset--;
      else if (!low && onset > 2 && attacks[onset - 2] > strength * 0.16) onset -= 2;
      else if (!low && onset >= 3 && attacks[onset - 3] > strength * 0.26 &&
          attacks[onset - 1] + attacks[onset - 2] > strength * 0.05) onset -= 3;
      else break;
    }
    const frame = Math.max(0, onset - (low ? 2.7 : 0.5));
    markers.push({ frame, strength });
  }
  return markers;
}

function smoothEvents(length, markers, sigma) {
  const signal = new Float32Array(length);
  const width = Math.ceil(sigma * 2.6);
  for (const { frame, strength } of markers) {
    const center = Math.round(frame);
    for (let i = Math.max(0, center - width); i <= Math.min(length - 1, center + width); i++) {
      signal[i] = Math.max(signal[i], strength * Math.exp(-0.5 * ((i - frame) / sigma) ** 2));
    }
  }
  return signal;
}

function features({ sub, shimmer, events, fps, level }) {
  const { length } = sub;
  const bass = rises(sub, true, level * 0.12);
  const air = rises(shimmer, false, level * 0.018);
  const broad = events.map(e => ({
    frame: e.time * fps,
    strength: clamp((e.strength - 0.66) * 1.2) * (0.58 + 0.42 * Math.max(e.kick, e.snare, e.hat))
  }));
  const low = smoothEvents(length, bass, 4.8);
  const high = smoothEvents(length, air, 3.4);
  const pulse = smoothEvents(length, broad, 3.4);
  const combo = low.map((v, i) => 0.86 * v + high[i] + pulse[i] * 0.47);
  return { air, low, high, pulse, combo };
}

// Subtract the local mean. Without this, the near-constant level of a
// compressed master contributes an almost equal score at every lag.
function correlations(signal, fps) {
  const avg = mean(signal, 55, 55);
  const band = signal.map((x, i) => x - avg[i]);
  const corr = new Float64Array(4 * Math.ceil(fps) + 4);
  const norm = band.reduce((s, x) => s + x * x, 1e-10);
  for (let lag = Math.floor(0.30 * fps); lag < corr.length; lag++) {
    let dot = 0;
    for (let k = lag; k < signal.length; k++) dot += band[k] * band[k - lag];
    corr[lag] = dot / norm;
  }
  return corr;
}

// Compare the global candidate with recurring percussion at one through
// four beats. This can reject a syllabic rhythm at 1.5 times the pulse.
function recurrence({ low, high, combo }, fps, grid) {
  const mix = correlations(combo, fps);
  const bass = correlations(low, fps);
  const air = correlations(high, fps);
  const score = lag => {
    let sum = 0;
    for (let i = 1; i <= 4; i++) {
      const index = Math.round(lag * i);
      const s = mix[index] * 0.46 + bass[index] * 0.30 + air[index] * 0.24;
      sum += s * beatWeights[i - 1];
    }
    return sum;
  };
  const base = 60 * fps / grid.bpm;
  let lag = base, best = -1;
  for (let k = Math.ceil(fps * 60 / 200); k <= fps; k += 0.125) {
    const value = score(k);
    if (value > best) { lag = k; best = value; }
  }
  const original = score(base);
  const override = best > Math.max(0.13, original + 0.078 + 0.13 * grid.confidence) && grid.confidence < 0.73;
  // A straight sixteenth-note pattern can also be counted in groups
  // of three. Test the four-subdivision clock only if the independent
  // percussion envelopes favor it over a weak global estimate.
  const regroup = grid.bpm >= 102 && !grid.halfTime && grid.beatsPerBar !== 3 &&
    grid.confidence < 0.55 && score(base * 4 / 3) > Math.max(0.3, original + 0.085, best * 0.96);
  return { lag: override ? lag : base, best, override, regroup };
}

// Fast offbeat hats can outvote a second kick in a close double. In busy
// passages also measure the *body* of the kick about 30 ms after its onset.
// Fade that vote out again when there are only one or two attacks per beat.
function trackingClock({ combo, air }, bass, lag) {
  const counts = new Int32Array(combo.length + 1);
  for (const hit of air) if (hit.strength > 0.21) counts[Math.round(hit.frame) + 1]++;
  for (let i = 1; i < counts.length; i++) counts[i] += counts[i - 1];
  const radius = Math.round(4 * lag);
  const weight = combo.map((_, i) => {
    const lo = Math.max(0, i - radius), hi = Math.min(combo.length, i + radius);
    const density = (counts[hi] - counts[lo]) * lag / (hi - lo);
    return clamp(density - 2);
  });
  if (!weight.some(x => x > 0)) return combo;
  const body = mean(bass, 2, 3);
  const level = body.slice().sort()[Math.floor(body.length * 0.99)] || 1;
  return combo.map((value, i) => {
    const energy = clamp((body[i + 6] || 0) / level - 0.52);
    return value + 1.8 * weight[i] * energy ** 1.5;
  });
}

// Look for sustained tempo changes. Compare short windows with their own
// delayed copies. Only give the tracker another choice if several beats
// repeat at a substantially better rate than the global clock.
function localPeriods(signal, lag) {
  const stride = Math.round(2 * lag);
  const average = mean(signal, 50, 50);
  const x = signal.map((v, i) => v - average[i]);
  const periods = [];
  for (let start = 0; start < x.length; start += stride) {
    const lo = Math.max(0, start - 2 * stride);
    const hi = Math.min(x.length, start + 3 * stride);
    const fit = distance => {
      let dot = 0, size = 0;
      for (let i = lo + distance; i < hi; i++) {
        const a = x[i], b = x[i - distance];
        dot += a * b;
        size += a * a + b * b;
      }
      return 2 * dot / (size + 1);
    };
    let best = 0, period = lag, nominal = 0;
    for (let d = Math.round(lag * 0.74); d <= lag * 1.30; d++) {
      const value = 0.42 * fit(d) + 0.58 * fit(2 * d);
      if (Math.abs(d - lag) < lag * 0.045) nominal = Math.max(nominal, value);
      if (value > best) { best = value; period = d; }
    }
    periods.push(best > Math.max(0.43, nominal + 0.18) ? period : 0);
  }
  return { stride, periods };
}

// Dynamic programming over possible beat positions. Penalize deviations
// from the nominal interval gently at first. A logarithmic cost tolerates
// a single section edit without drifting for the rest of the song.
function follow(f, fps, lag, clock = f.combo) {
  const len = clock.length;
  const scores = new Float32Array(len);
  const prev = new Int32Array(len);
  const { stride, periods } = localPeriods(clock, lag);
  const penalty = (k, target) => 0.41 * Math.log1p(((k - target) / (target * 0.038)) ** 2);
  const choices = periods.map(target => {
    const costs = [];
    for (let k = Math.round(lag * 0.72); k <= Math.round(lag * 1.32); k++) {
      const drag = penalty(k, lag);
      costs.push({ k, drag: target ? Math.min(drag, 0.035 + penalty(k, target)) : drag });
    }
    return costs;
  });
  let last = -1;
  for (let i = 0; i < len; i++) {
    const costs = choices[Math.floor(i / stride)];
    let best = i < lag * 1.03 ? 0 : -Infinity;
    let from = -1;
    for (let j = 0; j < costs.length; j++) {
      const { k, drag } = costs[j];
      if (k > i) break;
      const value = scores[i - k] - drag;
      if (value > best) { best = value; from = i - k; }
    }
    scores[i] = best + clock[i] - 0.26;
    prev[i] = from;
    if (i >= len - lag * 1.03 && (last === -1 || scores[i] > scores[last])) last = i;
  }
  // Recover the highest-scoring path from the end of the recording.
  const beats = [];
  while (last >= 0) {
    const i = last;
    beats.push({ time: i / fps, frame: i, low: f.low[i], high: f.high[i], pulse: f.pulse[i] });
    last = prev[last];
  }
  return beats.reverse();
}

// An isolated treble burst can pull a machine-steady pulse forward. Vote
// on the local clock using the surrounding beats on both sides. Keep
// deliberate tempo shifts and independently supported bass attacks intact.
function stabilize(beats, f, fps, lag) {
  const frames = beats.map(b => b.frame);
  for (let i = 6; i + 6 < beats.length; i++) {
    const b = beats[i];
    const projected = frames.slice(i - 6, i + 7).map((v, j) => v - (j - 6) * lag).sort((a, b) => a - b);
    const center = projected[6];
    const narrow = 0.012 * fps;
    if (projected.filter(p => Math.abs(p - center) <= narrow).length < 9) continue;
    const distance = Math.abs(b.frame - center);
    if (distance <= narrow && b.pulse > 0.62) b.locked = true;
    if (distance < 0.02 * fps || distance > lag * 0.15 || b.high < 0.28 ||
        Math.max(b.low, b.pulse) > 0.24) continue;
    const frame = Math.round(center);
    Object.assign(b, { frame, time: frame / fps, pulse: f.pulse[frame],
      high: f.high[frame], low: f.low[frame], locked: true });
  }
}

// A bright, recurrent noise burst is often a better reference than the
// loudest syllable or guitar note. Evaluate the bass and treble separately
// so a kick under the snare doesn't disqualify either instrument.
function beatEvidence(beats, events, body, bodyLevel, f, lag) {
  let cursor = 0;
  const radius = Math.min(Math.round(0.16 * lag), 13);
  const peak = (x, frame, span) => {
    let value = 0;
    for (let i = Math.max(0, frame - span); i <= Math.min(frame + span, x.length - 1); i++) {
      value = Math.max(value, x[i]);
    }
    return value;
  };
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i];
    const next = beats[i + 1]?.frame ?? b.frame + lag;
    const off = Math.round(0.5 * (next + b.frame));
    const low = peak(f.low, b.frame, radius);
    const high = peak(f.high, b.frame, radius);
    const mid = clamp((peak(body, b.frame + 5, 5) - 0.8 * peak(body, b.frame - 9, 4)) / bodyLevel);
    const offbeat = Math.max(peak(f.low, off, radius), peak(f.high, off, radius));
    let kick = 0, snare = 0;
    while (cursor < events.length && events[cursor].time < b.time - 0.08) cursor++;
    for (let j = cursor; j < events.length && events[j].time <= b.time + 0.08; j++) {
      const e = events[j];
      kick = Math.max(kick, e.kick * (1 - 0.7 * e.bassNote));
      snare = Math.max(snare, e.snare);
    }
    b.bass = low * 0.55 + kick * 0.45;
    b.snare = snare;
    b.crack = Math.sqrt(high) * (0.45 * snare + 0.32 * b.pulse + 0.23 * mid);
    b.bright = high;
    b.evidence = Math.max(low, high, offbeat * 0.82);
  }
}

// Pick the bar start after following the beat, in the recording's local time.
function findStart(beats, halfTime) {
  const bass = [0, 0, 0, 0], snap = [0, 0, 0, 0];
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i];
    bass[i % 4] += b.bass;
    snap[i % 4] += b.crack;
  }
  let phase = 0, best = -Infinity;
  const lead = beats.findIndex(b => b.bass > 0.53 && b.crack < 0.55);
  const scores = [];
  for (let i = 0; i < 4; i++) {
    const j = (i + 2) % 4;
    const backbeats = halfTime ? 2 * snap[j] : snap[(i + 1) % 4] + snap[(i + 3) % 4];
    const score = 1.5 * bass[i] + (halfTime ? 0 : 0.92 * bass[j]) - 0.65 * snap[i] + 1.23 * backbeats;
    scores.push(score);
    if (score > best) { phase = i; best = score; }
  }
  const alternate = (phase + 2) % 4;
  return lead % 4 === alternate && scores[alternate] > best * 0.97 ? alternate : phase;
}

// Learn where snares recur across adjacent measures. A repeating accent
// every third pulse can cross the boundaries of a four-beat display bar.
// Each position can call for a kick (+1), a snare (-1), or neither (0).
function roles(beats, phase, halfTime) {
  const result = [];
  for (let i = 0; i < beats.length; i++) {
    const step = (i - phase + 4) % 4;
    if (halfTime) {
      result.push(step === 0 ? 1 : step === 2 ? -1 : 0);
      continue;
    }
    const avg = [0, 0, 0], count = [0, 0, 0], pair = [0, 0], pairCount = [0, 0];
    for (let j = Math.max(i - 13, 0); j < Math.min(i + 14, beats.length); j++) {
      const x = beats[j].crack;
      avg[j % 3] += x;
      count[j % 3]++;
      pair[j % 2] += x;
      pairCount[j % 2]++;
    }
    for (let j = 0; j < 3; j++) avg[j] /= Math.max(1, count[j]);
    const strong = Math.max(...avg);
    const position = avg.indexOf(strong);
    const diff = strong - 0.5 * (avg[(position + 1) % 3] + avg[(position + 2) % 3]);
    const regular = Math.abs(pair[0] / pairCount[0] - pair[1] / pairCount[1]);
    if (strong > 0.31 && diff > Math.max(0.15, 1.25 * regular)) {
      result.push([-1, 1, 0][(i - position + 3) % 3]);
    } else result.push(step % 2 ? -1 : 1);
  }
  return result;
}

// Decide between straight and triplet pickups from between-beat attacks,
// excluding downbeats themselves. Require independent repeating evidence.
function subdivisions(beats, markers) {
  let i = 0, straight = 0, early = 0, late = 0;
  for (const { frame, strength } of markers) {
    if (strength < 0.24) continue;
    while (i + 1 < beats.length && beats[i + 1].frame <= frame) i++;
    if (i + 1 >= beats.length) break;
    const fraction = (frame - beats[i].frame) / (beats[i + 1].frame - beats[i].frame);
    if (Math.abs(fraction - 0.5) < 0.065) straight += strength;
    if (Math.abs(fraction - 1 / 3) < 0.065) early += strength;
    if (Math.abs(fraction - 2 / 3) < 0.065) late += strength;
  }
  return early + late > Math.max(4, beats.length * 0.054, 2.4 * straight);
}

// Preserve isolated count-ins, false starts and breaks even when the
// background remains loud. A few missing beats inside a run are fair game.
function regions(beats, lag) {
  const runs = [];
  let first = -1, last = -1, count = 0;
  for (let i = 0; i <= beats.length; i++) {
    const hit = beats[i]?.evidence >= 0.31;
    if (first >= 0 && (i - last > Math.max(3, Math.floor(2.4 / lag)) || i === beats.length)) {
      if (count >= 4 && count / (last - first + 1) >= 0.5) {
        runs.push([beats[first].time - 0.05, beats[last].time + lag * 0.86]);
      }
      first = -1;
      count = 0;
    }
    if (!hit) continue;
    if (first < 0) first = i;
    last = i;
    count++;
  }
  if (runs.length > 1 && runs[0][1] - runs[0][0] < 8 * lag && runs[1][0] - runs[0][1] > 5 * lag) {
    runs.shift();
  }
  return runs;
}

// Correct isolated early or late backbeats without dragging the neighboring
// kick across the bar. Only a narrow, prominent noise attack can do this.
function alignBackbeats(beats, assignments, f, fps, lag) {
  const reach = Math.round(Math.min(0.16 * lag, 0.11 * fps));
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i];
    if (assignments[i] !== -1 || beats[i].locked) continue;
    let frame = b.frame, best = f.high[frame];
    for (let j = b.frame - reach; j <= b.frame + reach; j++) {
      const value = f.high[j] - 0.43 * Math.abs(b.frame - j) / reach;
      if (value > best) { best = value; frame = j; }
    }
    if (best < 0.37 || f.high[frame] < 0.46) continue;
    b.time = frame / fps;
    b.frame = frame;
    b.bright = Math.max(b.bright, f.high[frame]);
    b.evidence = Math.max(b.evidence, b.bright);
    b.crack = Math.max(b.crack, b.bright * 0.55);
  }
}

// Keep short fills out of the space occupied by a real snare, including
// syncopations between the inferred beats and hits just across a bar line.
function protectedHits(markers, events, body, level, fps) {
  let cursor = 0;
  const hits = [];
  for (const { frame, strength } of markers) {
    if (strength < 0.28) continue;
    const i = Math.round(frame);
    const time = frame / fps;
    let before = 0, after = 0;
    for (let j = Math.max(0, i - 13); j < i - 6; j++) before = Math.max(before, body[j]);
    for (let j = i; j < Math.min(body.length, i + 12); j++) after = Math.max(after, body[j]);
    while (cursor < events.length && events[cursor].time < time - 0.06) cursor++;
    let snare = 0;
    for (let j = cursor; j < events.length && events[j].time < time + 0.06; j++) {
      snare = Math.max(snare, events[j].snare);
    }
    if (strength >= 0.86 || snare > 0.58 || after - 0.62 * before > 0.45 * level) hits.push(time);
  }
  return Float64Array.from(hits);
}

// Retain the fractional global clock where events already lie on it.
// A steady offbeat hi-hat can be more prominent than the actual downbeat.
function steady(beats, grid) {
  const eighth = 30 / grid.bpm;
  let active = 0, aligned = 0;
  for (const b of beats) {
    if (b.low + b.high + b.pulse < 0.26) continue;
    const phase = (b.time - grid.anchor) / eighth;
    if (Math.abs(phase - Math.round(phase)) * eighth < 0.028) aligned++;
    active++;
  }
  return aligned >= 0.87 * active;
}

// A busy eighth-note line can be the strongest clock in the recording.
// Only halve it when the low accents and the snare attacks both describe
// the slower groove. A fast kick/snare alternation fails the offbeat test.
function slowerGroove(beats, grid) {
  if (grid.bpm < 152 || grid.halfTime || grid.beatsPerBar === 3 || beats.length < 32) return null;
  const phases = Array.from({ length: 8 }, (_, j) => {
    const list = beats.filter((_, i) => i % 8 === j);
    const average = key => list.reduce((sum, b) => sum + b[key], 0) / list.length;
    const crack = average('crack');
    return { bass: average('bass'), crack, hit: average('pulse') + 0.65 * crack };
  });
  let winner = -1, best = 0;
  for (let i = 0; i < 8; i++) {
    const at = j => phases[(i + j) % 8];
    const off = (at(1).hit + at(3).hit + at(5).hit + at(7).hit) / 4;
    const snap = Math.min(at(2).hit, at(6).hit);
    const bass = (at(0).bass + at(4).bass - at(2).bass - at(6).bass) / 2;
    // A true fast backbeat can have a simultaneous kick on alternate
    // snares. Halving that pattern would turn a snare into every downbeat.
    const kickCrack = (at(0).crack + at(4).crack) / 2;
    if (Math.min(at(2).crack, at(6).crack) < 1.25 * kickCrack + 0.03) continue;
    if (snap < Math.max(0.32, 1.26 * off + 0.04) || bass < 0.11) continue;
    const score = snap - off + bass + 0.4 * at(0).bass;
    if (score > best) { winner = i; best = score; }
  }
  if (winner < 0) return null;
  const bpm = grid.bpm / 2;
  const bar = 240 / bpm;
  return { ...grid, bpm, anchor: (beats[winner].time + bar) % bar };
}

// With periodic pitched attacks, bright notes may repeat on *every* beat.
// The arrival of a new low note is a better cue to beat one in that case.
function lowArrivals(bands, level) {
  const rise = new Float32Array(bands[0].length);
  for (const band of bands.slice(0, 2)) {
    const before = mean(band, 17, 0), after = mean(band, 0, 17);
    for (let i = 1; i < rise.length - 1; i++) {
      rise[i] += clamp((after[i + 1] - 0.9 * before[i - 1]) / level);
    }
  }
  return rise;
}

function lowAccentPhase(beats, rise, meter) {
  const scores = new Float64Array(meter);
  for (const [i, b] of beats.entries()) {
    scores[i % meter] += rise[b.frame] + 0.2 * b.pulse;
  }
  return scores.indexOf(Math.max(...scores));
}

// A steady recording can still have a spoken intro, extended breakdown
// or a repeated three-beat accent. Measure these on the fractional clock
// itself, even if the loudest hi-hat falls on the intervening eighth.
function steadyGrid(input, f, body, bodyLevel, requireBackbeat = false) {
  const { grid, duration, events, fps } = input;
  const interval = 60 / grid.bpm;
  const meter = grid.beatsPerBar || 4;
  let start = grid.anchor % (meter * interval);
  if (start > 0.6 * interval) start -= meter * interval;
  const beats = [];
  for (let i = 0; start + interval * i < duration; i++) {
    const time = start + i * interval, frame = Math.round(time * fps);
    beats.push({ time, frame, pulse: f.pulse[frame] || 0 });
  }
  beatEvidence(beats, events, body, bodyLevel, f, interval * fps);
  const slower = slowerGroove(beats, grid);
  if (requireBackbeat && !slower) return null;
  if (slower) {
    const result = steadyGrid({ ...input, grid: slower }, f, body, bodyLevel);
    // Keep the opening pickup clear until the first confirmed kick.
    const first = beats.find(b => b.bass >= 0.45);
    if (result.spans.length && first && first.time < Math.min(12 * interval, result.spans[0][1])) {
      result.spans[0][0] = Math.max(result.spans[0][0], first.time - 0.05);
    }
    return result;
  }
  const assignments = meter === 3 ? tripleRoles(beats, 0, grid.backbeat) : roles(beats, 0, grid.halfTime);
  for (const b of beats) {
    b.evidence = Math.max(b.evidence, b.bass, b.snare * 0.8);
  }
  const spans = regions(beats, interval);
  if (spans.length) {
    if (spans[0][0] < 1.65 * interval) spans[0][0] = -0.05;
    if (duration - spans.at(-1)[1] < 1.65 * interval) spans.at(-1)[1] = duration;
  }
  const backbeats = beats.filter((b, i) => assignments[i] < 0 && b.evidence > 0.2);
  const recurring = backbeats.filter(b => b.snare > 0.47 ||
    (b.bright > 0.54 && b.crack > 0.25 && b.snare > 0.28));
  const consistent = recurring.length >= Math.max(4, backbeats.length * 0.65);
  // Maintain the regular slot detector for weak hits. A corroborated noise
  // burst in an established snare pattern can veto an accidental flam.
  const accents = beats.map((b, i) => ({
    role: assignments[i], bass: 0, bright: 0,
    crack: consistent && assignments[i] < 0 && (b.snare >= 0.48 ||
      (b.bright > 0.44 && b.snare >= 0.15)) ? 0.6 : 0
  }));
  return { ...grid, spans, accents };
}

function tripleRoles(beats, phase, backbeat) {
  return beats.map((_, i) => {
    const beat = (i + 3 - phase) % 3;
    return beat === 0 ? 1 : beat === backbeat ? -1 : 0;
  });
}

// A loud repeating hat can suggest a fast quarter note while the actual
// snare only sounds once per bar. Require a clear contrast in both bands.
function halfTimeAccent(beats, phase) {
  const strength = [0, 0, 0, 0], brightness = [0, 0, 0, 0];
  for (let i = 0; i < beats.length; i++) {
    const j = (i + 4 - phase) % 4;
    strength[j] += beats[i].crack;
    brightness[j] += beats[i].bright;
  }
  const bars = beats.length / 4;
  return bars >= 4 && brightness[2] > 0.53 * bars &&
    brightness[2] > 1.58 * Math.max(brightness[1], brightness[3]) &&
    strength[2] > Math.max(bars * 0.16, 1.42 * Math.max(strength[0], strength[1], strength[3]));
}

// When kick and snare recurrence is inconclusive, follow pitched attacks.
// Detect the finer pulse first so an unevenly played eighth stays in time.
function tonalGrid({ grid, tonalFlux, duration, bands, fps }) {
  if (!tonalFlux) return grid;
  const z = tonalFlux();
  const baseline = mean(z, 15, 15);
  const flux = z.map((v, i) => Math.max(0, v - 0.96 * baseline[i]));
  const ref = flux.slice().sort()[Math.floor(flux.length * 0.985)];
  if (!ref) return grid;
  const local = mean(flux, 160, 160);
  const peaks = [];
  for (let i = 1; i + 1 < flux.length; i++) {
    const v = flux[i];
    if (v < ref * 0.05 || flux[i - 1] > v || flux[i + 1] >= v) continue;
    const strength = clamp(v / Math.max(ref * 0.22, local[i] * 5.2));
    if (strength < 0.16) continue;
    let peak = true;
    for (let j = i - 7; j <= i + 7; j++) {
      if (flux[j] > v) { peak = false; break; }
    }
    if (peak) peaks.push({ frame: 2 * i - 0.65, strength });
  }
  const signal = smoothEvents(bands[0].length, peaks, 4);
  const corr = correlations(signal, fps);
  let lag, best = 0;
  for (let d = Math.ceil(0.3 * fps); d < fps; d += 0.125) {
    const value = 0.50 * corr[Math.round(d)] + 0.30 * corr[Math.round(2 * d)] +
      0.12 * corr[Math.round(3 * d)] + 0.08 * corr[Math.round(4 * d)];
    if (value > best) { lag = d; best = value; }
  }
  if (best < 0.16) return grid;
  const pulses = follow({ combo: signal, low: signal, high: signal, pulse: signal }, fps, lag);
  if (pulses.length < 8 || pulses.filter(p => p.pulse >= 0.31).length < pulses.length * 0.45) return grid;
  for (const p of pulses) p.evidence = p.pulse;
  const spans = regions(pulses, lag / fps);
  if (!spans.length) return grid;

  // A played arpeggio can speed up and slow down enough to wash out its
  // two-note correlation. Count supported pairs on the moving clock too.
  const pairs = pulses.filter((p, i) => p.pulse >= 0.31 && pulses[i - 1]?.pulse >= 0.31);
  const paired = pairs.length >= pulses.length * 0.72 ||
    corr[Math.round(2 * lag)] > 0.6 * corr[Math.round(lag)];
  const stride = lag < fps * 0.46 && paired ? 2 : 1;
  const { meter, phase } = tonalMeter(pulses, bands[1], stride);
  const interval = lag * stride / fps;
  const sample = i => pulses[i]?.time ?? (i < 0 ? pulses[0].time + i * lag / fps :
    pulses.at(-1).time + (i - pulses.length + 1) * lag / fps);
  const points = [], upbeats = [];
  const first = sample(phase) > 0.6 * interval ? phase - stride * meter : phase;
  for (let i = first; ; i += stride) {
    const time = sample(i);
    points.push(time);
    if (time >= duration - 0.04 && (points.length - 1) % meter === 0) break;
    if (stride === 2) upbeats.push(sample(i + 1));
  }
  const anchor = points.find((t, i) => i % meter === 0 && t >= spans[0][0]) ?? sample(phase);
  return { bpm: Math.round(60000 / interval) / 1000, anchor, halfTime: false, triplets: false,
    beatsPerBar: meter, confidence: clamp(best * 1.55), tonal: true, spans,
    points: Float64Array.from(points), upbeats: stride === 2 ? Float64Array.from(upbeats) : undefined };
}

// Compare low-register changes at three- and four-beat intervals. A
// consistent three-beat cycle should not rotate against a four-beat bar.
function tonalMeter(pulses, body, stride) {
  const power = Float32Array.from(pulses, ({ frame }) => {
    let peak = 0;
    for (let j = frame; j < Math.min(frame + 12, body.length); j++) peak = Math.max(peak, body[j]);
    return Math.log(1e-5 + peak);
  });
  const avg = mean(power, 10, 10);
  // Exclude zero padding from the moving mean near either end. Bound
  // extreme log-level jumps (fades to digital silence) before correlation.
  const changes = power.map((p, i) => {
    const count = 1 + Math.min(10, i) + Math.min(10, power.length - i - 1);
    return Math.tanh(p - avg[i] * 21 / count);
  });
  const similarity = n => {
    const d = stride * n;
    let dot = 0, size = 0;
    for (let i = d; i < changes.length; i++) {
      const x = changes[i], y = changes[i - d];
      dot += x * y;
      size += x * x + y * y;
    }
    return 2 * dot / (size + 1e-6);
  };
  const meter = pulses.length >= 12 * stride && similarity(3) > Math.max(0.21, similarity(4) + 0.14) ? 3 : 4;
  const weights = new Float64Array(meter * stride);
  for (let i = 0; i < pulses.length; i++) {
    weights[i % weights.length] += pulses[i].pulse * (1 + 0.55 * changes[i]);
  }
  return { meter, phase: weights.indexOf(Math.max(...weights)) };
}

export function tracePulse(input) {
  const { grid, events, bands, fps, duration } = input;
  const f = features(input);
  const r = recurrence(f, fps, grid);
  const weakPulse = r.best < 0.11;
  // Repeated pitched notes can produce a confident but misleading fixed
  // tempo even without any drum transients. Verify against the spectrum.
  const fewAttacks = r.best < 0.32 && f.air.filter(m => m.strength > 0.18).length < duration * 0.2;
  if (fewAttacks || (weakPulse && grid.confidence < 0.55)) {
    const tonal = tonalGrid(input);
    if (tonal.tonal) return tonal;
  }
  if (weakPulse || events.length < 12) return grid;
  const body = bands[1];
  const bodyLevel = body.slice().sort()[Math.floor(body.length * 0.99)] || 1;
  const pitched = input.pitched && r.best >= 0.2;
  if (!pitched && r.regroup) {
    // Probe eighths on the alternate clock. Both kick and snare contrasts
    // must survive the same test as an apparent double-time recording.
    const bpm = grid.bpm * 0.75;
    const probe = { ...grid, bpm: 2 * bpm, anchor: bestPhase(events, bpm).anchor };
    const result = steadyGrid({ ...input, grid: probe }, f, body, bodyLevel, true);
    if (result) return result;
  }
  const rise = pitched ? lowArrivals(bands, input.level) : null;
  const clock = trackingClock(f, bands[0], r.lag);
  const beats = follow(f, fps, r.lag, rise ? clock.map((v, i) => v + 0.2 * rise[i]) : clock);
  if (beats.length < 8) return grid;
  const triplets = subdivisions(beats, f.air);
  if (!pitched && !triplets && !r.override && grid.confidence >= 0.5 && steady(beats, grid)) {
    return steadyGrid(input, f, body, bodyLevel);
  }
  stabilize(beats, f, fps, r.lag);
  beatEvidence(beats, events, body, bodyLevel, f, r.lag);
  const kicks = [0, 0, 0], snares = [0, 0, 0];
  for (const [i, b] of beats.entries()) {
    kicks[i % 3] += b.bass;
    snares[i % 3] += b.crack;
  }
  const triple = tripleCycle(kicks, snares, beats.length / 3);
  const meter = triple ? 3 : 4;
  let halfTime = !triple && grid.halfTime && !r.override;
  const phase = pitched ? lowAccentPhase(beats, rise, meter) :
    triple?.phase ?? findStart(beats, halfTime);
  if (!triple && !pitched) halfTime ||= halfTimeAccent(beats, phase);
  const assignments = pitched ? null : triple ? tripleRoles(beats, phase, triple.backbeat) : roles(beats, phase, halfTime);
  if (!pitched) alignBackbeats(beats, assignments, f, fps, r.lag);

  // Several "snares" on practically every beat usually indicate distorted
  // vocals. Require corroboration in the upper band to treat them as drums.
  const noisy = events.filter(e => e.snare > 0.57).length > 0.92 * beats.length;
  if (noisy && f.air.length > beats.length * 0.2) {
    for (const e of events) {
      const frame = Math.round(e.time * fps);
      let strength = 0;
      for (let i = Math.max(0, frame - 8); i < Math.min(f.high.length, frame + 9); i++) strength = Math.max(strength, f.high[i]);
      e.snare *= Math.min(1, 0.22 + 1.86 * strength);
    }
  }

  const lag = r.lag / fps;
  const spans = regions(beats, lag);
  const protectedTimes = pitched ? undefined : protectedHits(f.air, events, body, bodyLevel, fps);
  // Pad a partial first or last bar. There is one extra point at the end
  // so every beat has two endpoints for interpolating its subdivisions.
  const points = [];
  let first = phase;
  if (beats[first].time > 0.6 * lag) first -= meter;
  const point = i => beats[i]?.time ?? (i < 0 ? beats[0].time + i * lag :
    beats.at(-1).time + (i - beats.length + 1) * lag);
  const accents = [];
  for (let i = first; ; i++) {
    const t = point(i);
    points.push(t);
    if (t >= duration - 0.04 && (i - first) % meter === 0) break;
    const b = beats[i];
    if (assignments) accents.push({ role: assignments[i] || 0, bass: b?.bass || 0, bright: b?.bright || 0,
      crack: b?.crack || 0 });
  }
  const anchor = points.find((t, i) => i % meter === 0 && t >= (spans[0]?.[0] ?? -0.05)) ?? beats[phase].time;
  const confidence = clamp(Math.max(grid.confidence, r.best * 1.7));
  if (pitched) return {
    bpm: Math.round(60 / lag * 1000) / 1000, anchor, halfTime: false, confidence, beatsPerBar: meter,
    points: Float64Array.from(points), triplets, spans, tonal: true
  };
  return {
    bpm: Math.round(60 / lag * 1000) / 1000, anchor, halfTime, confidence, beatsPerBar: meter,
    points: Float64Array.from(points), accents, triplets, spans, protectedTimes
  };
}
