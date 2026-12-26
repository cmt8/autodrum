import { hyperBar, crossRhythm } from './styles.js';
import { finishLoop, loopBar, newLoop } from './loop.js';

export const DRUMS = ['snare', 'kick', 'hat'];
export const DEFAULT_MIX = Object.freeze({
  volume: 0.75, intensity: 0.6, style: 'adaptive', speed: 1.2, poly: 0, polyLevel: 0.65,
  bassLevel: 0.75, take: 0
});
export const isHyper = style => style === 'hyper';
export const playbackSpeed = mix => isHyper(mix.style) ? mix.speed || 1.2 : 1;

const limit = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const mod = (n, by) => ((n % by) + by) % by;
const regularRoles = [1, -1, 1, -1];
const halfTimeRoles = [1, 0, -1, 0];
const tripleRoles = [1, -1, 0];

// A nudge moves the completed part, including its timing variations. A
// manually specified BPM or beat one instead defines a new fixed clock.
export function adjustTiming(detected, settings, nudge) {
  if (settings.bpm !== detected.bpm || nudge == null) return settings;
  const meter = settings.beatsPerBar || 4;
  const sameMeter = (detected.beatsPerBar || 4) === meter;
  if (!nudge && sameMeter && settings.halfTime === detected.halfTime && !!settings.triplets === !!detected.triplets) {
    return detected;
  }
  const roles = meter === 3 ? tripleRoles : settings.halfTime ? halfTimeRoles : regularRoles;
  const accents = sameMeter && settings.halfTime === detected.halfTime ? detected.accents :
    detected.accents?.map((a, i) => ({ ...a, role: roles[i % meter] }));
  let points = detected.points;
  if (points && !sameMeter) {
    const times = [...points];
    while ((times.length - 1) % meter) times.push(times.at(-1) + 60 / detected.bpm);
    points = Float64Array.from(times);
  }
  return { ...detected, ...settings, points, anchor: detected.anchor + nudge, nudge, accents };
}

export function layout(duration, grid) {
  const beat = 60 / grid.bpm;
  const beats = grid.beatsPerBar || 4;
  const bar = beats * beat;
  if (grid.points) {
    const points = grid.nudge ? grid.points.map(t => t + grid.nudge) : grid.points;
    const upbeats = grid.nudge ? grid.upbeats?.map(t => t + grid.nudge) : grid.upbeats;
    let count = (points.length - 1) / beats;
    while (count > 1 && points[(count - 1) * beats] >= duration - 0.04) count--;
    return { start: points[0], beat, bar, beats, points, upbeats, count,
      division: grid.triplets ? 3 : 4 };
  }
  let start = mod(grid.anchor, bar);
  if (start > beat * 0.6) start -= bar;
  if (Math.abs(start) < 1e-6) start = 0;
  return { start, beat, bar, beats, division: grid.triplets ? 3 : 4, count: Math.max(1, Math.ceil((duration - start - 0.04) / bar)) };
}

export function beatAt(map, index) {
  return map.points ? map.points[index] : map.start + map.beat * index;
}

export function barAt(time, map) {
  if (map.points) {
    let first = 0, end = map.count;
    while (first + 1 < end) {
      const mid = (first + end) >>> 1;
      if (map.points[mid * map.beats] > time) end = mid;
      else first = mid;
    }
    return first;
  }
  return limit(Math.floor((time - map.start) / map.bar), 0, map.count - 1);
}

export function stepPosition(time, map, bar, cross = false) {
  let i = bar * map.beats;
  if (time < beatAt(map, i)) return -1;
  while (i < (bar + 1) * map.beats - 1 && time >= beatAt(map, i + 1)) i++;
  const t = beatAt(map, i);
  const end = beatAt(map, i + 1);
  let phase = (time - t) / (end - t);
  const mid = map.upbeats?.[i];
  if (!cross && mid > t && mid < end) {
    phase = time < mid ? 0.5 * (time - t) / (mid - t) : 0.5 + 0.5 * (time - mid) / (end - mid);
  }
  const count = cross ? map.poly : map.division * map.beats;
  return Math.min(count, ((i % map.beats) + phase) * count / map.beats);
}

export function stepAt(time, map, bar, cross = false) {
  const count = cross ? map.poly : map.division * map.beats;
  return Math.min(count - 1, Math.floor(stepPosition(time, map, bar, cross) + 1e-9));
}

function trackedSlot(map, bar, step) {
  const beat = bar * map.beats + Math.floor(step / map.division);
  const phase = (step % map.division) / map.division;
  if (map.upbeats?.[beat] != null) {
    const mid = map.upbeats[beat];
    return phase < 0.5 ? map.points[beat] + 2 * phase * (mid - map.points[beat]) :
      mid + 2 * (phase - 0.5) * (map.points[beat + 1] - mid);
  }
  return map.points[beat] * (1 - phase) + map.points[beat + 1] * phase;
}

function energyIn(energy, start, end) {
  const from = Math.max(0, Math.floor(start * 20));
  const to = Math.min(energy.length, Math.ceil(end * 20));
  let sum = 0;
  for (let i = from; i < to; i++) sum += energy[i] ** 2;
  return Math.sqrt(sum / Math.max(1, to - from));
}

function quantile(values, q, fallback) {
  if (values.length === 0) return fallback;
  values.sort((a, b) => a - b);
  return values[Math.floor((values.length - 1) * q)];
}

function windowOf(events, start, end) {
  let lo = 0, hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (events[mid].time < start) lo = mid + 1;
    else hi = mid;
  }
  let i = lo;
  while (i < events.length && events[i].time < end) i++;
  return events.slice(lo, i);
}

// Estimate the local push/pull and swing from strong accents over three bars.
// A manual anchor is literal. Only tightly clustered offbeats imply swing.
function pulse(events, start, beat, automatic, hyper) {
  const errors = [], upbeats = [];
  for (const e of events) {
    if (e.strength < 1.04) continue;
    const phase = (e.time - start) / beat;
    const delta = (phase - Math.round(phase)) * beat;
    if (Math.abs(delta) < Math.min(0.09, beat * 0.18)) errors.push(delta);
    const fraction = mod(phase, 1);
    if (fraction > 0.39 && fraction < 0.71) upbeats.push(fraction);
  }
  let shift = automatic && errors.length >= 4 ? quantile(errors, 0.5, 0) : 0;
  const maxShift = hyper ? 0.016 : 0.055;
  shift = Math.abs(shift) < 0.009 ? 0 : limit(shift, -maxShift, maxShift);
  let swing = 0;
  if (upbeats.length >= 5) {
    const center = quantile(upbeats, 0.5, 0.5);
    const spread = quantile(upbeats.map(x => Math.abs(x - center)), 0.65, 1);
    if (spread < 0.044 && center - shift / beat > 0.55) {
      swing = limit(center - shift / beat - 0.5, 0, 0.17);
    }
  }
  return step => start + shift + (step / 4 + [0, swing / 2, swing, swing / 2][step % 4]) * beat;
}

// Keep each instrument independent. A loud hat should not veto a missing
// downbeat, and a full bar of kicks should not silence the snare response.
function readSlot(events, at, beat) {
  const slot = { at, snare: 0, kick: 0, hat: 0, attack: 0, clearance: 1 };
  const radius = Math.min(0.081, 0.20 * beat);
  for (const e of events) {
    const gap = Math.abs(e.time - at);
    if (gap > 0.16) continue;
    if (e.snare >= 0.57) slot.clearance = Math.min(slot.clearance, gap / 0.16);
    if (gap > radius) continue;
    slot.attack = Math.max(slot.attack, e.strength);
    for (const instrument of DRUMS) {
      if (instrument === 'hat' && gap > 0.05) continue;
      const strength = instrument === 'kick' ? e.kick * (1 - 0.7 * (e.bassNote || 0)) : e[instrument];
      if (strength > slot[instrument]) {
        slot[instrument] = strength;
        slot[instrument + 'Event'] = e;
      }
    }
  }
  return slot;
}

function songContext(track, map) {
  const { energy, events, duration } = track;
  const accents = events.filter(e => e.strength >= 1.05);
  const first = accents[0]?.time ?? 0, last = accents.at(-1)?.time ?? duration;
  const tail = accents.length >= 5 && duration - last > map.bar &&
    energyIn(energy, last + map.beat, duration) < 0.23 ? last + map.beat * 0.25 : duration;
  const lead = first > map.bar && energyIn(energy, 0, first - map.beat) < 0.12 ? first - 0.05 : 0;
  const levels = Array.from({ length: map.count }, (_, i) => {
    return energyIn(energy, beatAt(map, map.beats * i), beatAt(map, map.beats * (i + 1)));
  });
  const normal = Math.max(0.18, quantile(levels.filter(l => l > 0.025), 0.72, 1));
  return { lead, tail, levels, normal };
}

// Anchor gains to actual 40 ms drum attacks. The local bed sets a floor so a
// very full mix gets a clearly audible response even with little empty space.
function reference(track, context, bar, local, intensity) {
  const activity = limit(context.levels[bar] / context.normal, 0, 1.22);
  const bed = track.level * Math.pow(activity, 0.68);
  const attacks = local.filter(e => e.kick > 0.45 || e.snare > 0.48)
    .map(e => e.rms).filter(Number.isFinite);
  const match = quantile(attacks, 0.72, bed);
  const ref = 0.53 * bed + 0.47 * limit(match, bed * 0.80, bed * 1.48);
  return { ref: ref * (0.9 + 0.18 * intensity), activity };
}

function arrangeBar(track, grid, map, section, bar, intensity, hits, last, loop) {
  const { events, energy, sampleRate, duration } = track;
  const { beats, hyper, speed } = map;
  const start = beatAt(map, beats * bar);
  const local = windowOf(events, start - map.bar, start + 2 * map.bar);
  const { ref: base, activity } = reference(track, section, bar, local, intensity);
  const ref = base * (grid.phrased ? 0.57 + 0.21 * Math.min(1, activity) : grid.tonal ? 0.8 : 1);
  if (activity < 0.055) return;
  const division = map.division;
  const at = map.points ? step => trackedSlot(map, bar, step) :
    grid.triplets || grid.phrased ? step => start + step * map.beat / division :
      pulse(local, start, map.beat, grid === track.grid || grid.nudge != null, hyper);
  const slots = Array.from({ length: beats * division }, (_, step) => readSlot(local, at(step), map.beat));
  if (grid.protectedTimes?.length) {
    const times = grid.protectedTimes;
    let lo = 0, hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (times[mid] < start - 0.18) lo = mid + 1;
      else hi = mid;
    }
    for (const s of slots) {
      while (lo < times.length && times[lo] < s.at - 0.16) lo++;
      for (let j = lo; j < times.length && times[j] < s.at + 0.16; j++) {
        s.clearance = Math.min(s.clearance, Math.abs(times[j] - s.at) / 0.16);
      }
    }
  }
  const backbeats = [], kicks = [];
  for (let i = 0; i < beats; i++) {
    const step = i * division;
    const accent = grid.accents?.[bar * beats + i];
    const role = accent?.role ?? (beats === 3 ? tripleRoles : grid.halfTime ? halfTimeRoles : regularRoles)[i];
    if (role < 0) backbeats.push(step);
    if (role > 0) kicks.push(step);
    if (accent) {
      const s = slots[step];
      s.bright = accent.bright;
      s.hat = Math.max(s.hat, accent.bright);
      s.snare = Math.max(s.snare, Math.min(1, 1.19 * accent.crack + 0.12 * accent.bright));
      if (role < 0 && (accent.bright > 0.35 || (accent.bright >= 0.24 && accent.crack >= 0.15))) {
        s.snare = Math.max(s.snare, 0.68);
      }
      s.kick = Math.max(s.kick, accent.bass);
    }
  }
  const used = new Set();
  const density = intensity * limit(0.57 + 0.59 * activity) * (grid.phrased ? 0.57 : grid.tonal ? 0.82 : 1);
  const busy = slots.filter(s => s.hat > 0.55 || s.kick > 0.55 || s.snare > 0.55).length;
  const planned = [];
  const audible = (time, instrument) => {
    if (time >= Math.min(duration - 0.024, section.tail) || time < section.lead) return false;
    if (grid.spans?.length && !grid.spans.some(([lo, hi]) => time >= lo && time < hi)) return false;
    const nearby = energyIn(energy, time - 0.45 * map.beat, time + 0.48 * map.beat);
    if (nearby >= 0.02) return true;
    // A rest within the pulse is fair game, silence in an intro isn't.
    return instrument !== 'hat' && instrument !== 'perc' &&
      energyIn(energy, time - 1.2 * map.beat, time) >= 0.08 &&
      energyIn(energy, time, time + 1.2 * map.beat) >= 0.08;
  };
  const place = (instrument, step, weight, role) => {
    const slot = slots[step];
    const existing = slot[instrument];
    const e = slot[instrument + 'Event'];
    const support = existing >= 0.13;
    const offset = (instrument === 'snare' ? e?.snareTime : null) ?? e?.time ?? slot.at;
    // A smeared bass tail or an isolated syllable is a poor timing reference.
    const tolerance = instrument === 'snare' && role === 'backbeat' ? 0.033 :
      instrument === 'kick' && existing > 0.42 && !(slot.bright > 0.45) ? 0.024 : 0.012;
    const close = !grid.tonal && ((!map.points && !hyper) || Math.abs(offset - slot.at) <= tolerance);
    const time = Math.max(0, support && close ? offset : slot.at);
    if (slot.at < -0.035 || !audible(time, instrument)) return;
    if (instrument === 'snare' && slot.clearance < 0.58) return;
    const frame = Math.round(time * sampleRate);
    const gain = ref * weight;
    planned.push({ frame, instrument, bar, step, gain, support, role });
    if (instrument !== 'hat') used.add(step);
  };

  // Play the backbeat where absent. Align weak hits once, at their actual
  // time, and leave established snares alone even at maximum intensity.
  let occupied = 0;
  for (const step of backbeats) {
    const s = slots[step];
    if (s.snare >= 0.61 || s.clearance < 0.58) { occupied++; continue; }
    const weight = s.snare < 0.13 ? 0.91 : 0.85 - 0.55 * s.snare;
    place('snare', step, weight * (step === 3 * division ? 1.04 : 1), 'backbeat');
  }

  // The one gets a full kick in a hole, or just a short midrange attack
  // over an existing kick. Do not put a second sub-bass tail underneath it.
  for (const step of kicks) {
    const s = slots[step];
    if (density < (step ? 0.27 : 0.07)) continue;
    if (map.points && s.snare >= 0.7 && s.kick < 0.45 && step) continue;
    const accent = step === 0 ? 1 : 0.84;
    if (s.kick >= 0.57) {
      if (density > 0.31 && (!step || s.snare < 0.74)) {
        place('kick', step, (s.snare < 0.74 ? 0.80 : 0.60) * accent, 'attack');
      }
    } else {
      place('kick', step, (1.16 - 0.49 * s.kick) * accent, 'downbeat');
    }
  }

  // Choose a pickup into beat one or three, listening for open slots in
  // this bar. Penalize collisions, not the total number of drums in the bar.
  const pick = (options, instrument) => {
    let winner = -1, best = -Infinity;
    for (const [index, step] of options.entries()) {
      const s = slots[step];
      const clearance = map.points && instrument !== 'snare' ? 0.51 : 0.76;
      if (!s || used.has(step) || s[instrument] > 0.43 || s.clearance < clearance) continue;
      if (instrument === 'snare' && s.kick > 0.7) continue;
      const score = -0.13 * index - 0.6 * s[instrument] - 0.34 * s.kick -
        0.25 * s.snare - 0.13 * s.hat - 0.15 * s.attack;
      if (score > best) { winner = step; best = score; }
    }
    return winner;
  };
  const up = i => i * division + 2;
  const late = i => i * division + (division === 3 ? 1 : 3);
  const crowded = occupied > 0 && occupied === backbeats.length;
  const answer = crowded || (occupied && density > 0.36) || density > 0.71 ||
    (density > 0.51 && bar % 4 === 3);
  if (answer && activity > 0.24 && (density > 0.17 || bar % 2 === 1)) {
    const options = bar % 2 ? [up(3), late(3), up(1), up(0), up(2), late(1)] :
      [up(1), up(3), late(1), late(3), up(2), up(0)];
    const step = pick(options, 'snare');
    if (step !== -1) place('snare', step, crowded ? 0.72 : 0.48, 'answer');
    if (density > 0.85 && occupied) {
      const second = pick(step >= 2 * division ? [up(1), up(0), late(1)] : [up(3), up(2), late(3)], 'snare');
      if (second !== -1) place('snare', second, 0.48, 'answer');
    }
  }

  if (!hyper && density >= 0.46 && (!grid.tonal || density >= 0.62)) {
    const step = pick(bar % 2 ? [up(beats - 1), up(1), up(2), up(0)] : [up(1), up(beats - 1), up(0), up(2)], 'kick');
    if (step !== -1) place('kick', step, 0.71, 'pickup');
    if (density > 0.83) {
      const extra = pick([late(2), late(0), 2 * division + 1, late(3)], 'kick');
      if (extra !== -1) place('kick', extra, 0.49, 'pickup');
    }
  }

  if (!hyper && density > 0.18) {
    let hats = 0;
    for (let i = 0; i < 2 * beats; i++) {
      const upbeat = i % 2 === 1;
      const step = Math.floor(i / 2) * division + (upbeat ? 2 : 0);
      const s = slots[step];
      if (s.hat >= 0.56 || (!upbeat && (density < 0.4 || busy >= 7))) continue;
      if (s.snare > 0.65 || (used.has(step) && busy >= 6)) continue;
      place('hat', step, (upbeat ? 0.21 : 0.15) * (1 - 0.35 * s.hat), 'pulse');
      hats++;
    }
    if ((density > 0.43 && hats < 3) || density > 0.77) {
      const options = division === 3 ? [[1, 4], [7, 10]] : [[3, 1, 7, 5], [11, 15, 9, 13]];
      for (const choices of options) {
        const step = pick(choices, 'hat');
        if (step !== -1) place('hat', step, density > 0.77 ? 0.17 : 0.14, 'pickup');
      }
    }
  }
  const end = beatAt(map, beats * (bar + 1));
  const add = (instrument, step, time, weight, role, voice) => {
    if (!audible(time, instrument)) return;
    const frame = Math.round(time * sampleRate);
    planned.push({ frame, instrument, bar, step, gain: ref * weight, role, voice, support: false });
  };
  if (hyper) hyperBar({ map, grid, bar, density, activity, slots, end, add, planned,
    protectedTimes: grid.protectedTimes, local, sampleRate });
  if (loop) loopBar(loop, { track, grid, map, bar, activity, section, density, ref, slots, end, planned, audible });
  if (map.poly) crossRhythm({ map, bar, density, add, beat: i => beatAt(map, beats * bar + i) });
  // Check spacing in time order (priority order above is intentionally different).
  for (const h of planned.sort((a, b) => a.frame - b.frame)) {
    const spacing = hyper ? (h.instrument === 'kick' ? 0.062 : h.instrument === 'snare' ? 0.044 : 0.033) :
      h.instrument === 'hat' ? 0.052 : 0.086;
    if (h.frame - last[h.instrument] < sampleRate * spacing * speed) continue;
    last[h.instrument] = h.frame;
    hits.push(h);
  }
}

export function arrange(track, grid, intensity, options = DEFAULT_MIX) {
  // Score collisions and silence at the detected positions. Shift the
  // finished notes once, without snapping them back onto the recording.
  const base = grid.nudge ? { ...grid, anchor: grid.anchor - grid.nudge, nudge: 0 } : grid;
  const map = layout(track.duration, base);
  map.hyper = isHyper(options.style);
  map.speed = playbackSpeed(options);
  map.poly = options.poly ? (options.poly === 5 ? 5 : map.beats === 3 ? 4 : 3) : 0;
  map.polyLevel = options.polyLevel ?? DEFAULT_MIX.polyLevel;
  const hits = [];
  const last = { snare: -Infinity, hat: -Infinity, kick: -Infinity, perc: -Infinity };
  const section = songContext(track, map);
  const loop = map.hyper ? newLoop(options.take ?? DEFAULT_MIX.take) : null;
  for (let i = 0; i < map.count; i++) arrangeBar(track, grid, map, section, i, intensity, hits, last, loop);
  if (map.hyper) map.division *= 2;
  const delta = Math.round((grid.nudge || 0) * track.sampleRate);
  if (loop) finishLoop(loop, delta, track.length);
  if (grid.nudge) {
    for (const hit of hits) hit.frame += delta;
    const inside = hits.filter(h => h.frame >= 0 && h.frame < track.length);
    map.start += grid.nudge;
    if (map.points) map.points = map.points.map(t => t + grid.nudge);
    if (map.upbeats) map.upbeats = map.upbeats.map(t => t + grid.nudge);
    return { map, hits: inside, loop };
  }
  return { map, hits, loop };
}
