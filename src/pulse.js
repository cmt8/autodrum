// The onset envelopes in this module use analysis frames (~5 ms).
// The externally visible grid always uses seconds.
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
  return { lag: override ? lag : base, best, override };
}

// Dynamic programming over possible beat positions. Penalize deviations
// from the nominal interval gently at first. A logarithmic cost tolerates
// a single section edit without drifting for the rest of the song.
function follow(f, fps, lag) {
  const clock = f.combo;
  const len = clock.length;
  const scores = new Float32Array(len);
  const prev = new Int32Array(len);
  const tolerance = Math.round(lag * 0.25);
  const costs = [];
  for (let k = Math.round(lag) - tolerance; k <= Math.round(lag) + tolerance; k++) {
    costs.push({ k, drag: 0.41 * Math.log1p(((k - lag) / (lag * 0.038)) ** 2) });
  }
  let last = -1;
  for (let i = 0; i < len; i++) {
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
  for (let i = 0; i < 4; i++) {
    const j = (i + 2) % 4;
    const backbeats = halfTime ? 2 * snap[j] : snap[(i + 1) % 4] + snap[(i + 3) % 4];
    const score = 1.5 * bass[i] + (halfTime ? 0 : 0.92 * bass[j]) - 0.65 * snap[i] + 1.23 * backbeats;
    if (score > best) { phase = i; best = score; }
  }
  return phase;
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
    if (assignments[i] !== -1) continue;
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

export function tracePulse(input) {
  const { grid, events, bands, fps, duration } = input;
  const f = features(input);
  const r = recurrence(f, fps, grid);
  if (r.best < 0.11) return grid;
  const beats = follow(f, fps, r.lag);
  if (beats.length < 8) return grid;
  const triplets = subdivisions(beats, f.air);
  if (!triplets && !r.override && grid.confidence >= 0.5 && steady(beats, grid)) return grid;
  const body = bands[1];
  const bodyLevel = body.slice().sort()[Math.floor(body.length * 0.99)] || 1;
  beatEvidence(beats, events, body, bodyLevel, f, r.lag);
  const halfTime = grid.halfTime && !r.override;
  const phase = findStart(beats, halfTime);
  const assignments = roles(beats, phase, halfTime);
  alignBackbeats(beats, assignments, f, fps, r.lag);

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
  const protectedTimes = protectedHits(f.air, events, body, bodyLevel, fps);
  // Pad a partial first or last bar. There is one extra point at the end
  // so every beat has two endpoints for interpolating its subdivisions.
  const points = [];
  let first = phase;
  if (beats[first].time > 0.6 * lag) first -= 4;
  const point = i => beats[i]?.time ?? (i < 0 ? beats[0].time + i * lag :
    beats.at(-1).time + (i - beats.length + 1) * lag);
  const accents = [];
  for (let i = first; ; i++) {
    const t = point(i);
    points.push(t);
    if (t >= duration - 0.04 && (i - first) % 4 === 0) break;
    const b = beats[i];
    accents.push({ role: assignments[i] || 0, bass: b?.bass || 0, bright: b?.bright || 0,
      crack: b?.crack || 0 });
  }
  const anchor = points.find((t, i) => i % 4 === 0 && t >= (spans[0]?.[0] ?? -0.05)) ?? beats[phase].time;
  const confidence = clamp(Math.max(grid.confidence, r.best * 1.7));
  return {
    bpm: Math.round(60 / lag * 1000) / 1000, anchor, halfTime, confidence,
    points: Float64Array.from(points), accents, triplets, spans, protectedTimes
  };
}
