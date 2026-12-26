// Compose in the recording's time base. The beat tracker has already found
// rests, swing and meter. The renderer converts these positions to output
// frames once, at the same speed as the sampled drum part.
const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const distance = (a, b) => ((a - b + 18) % 12 + 12) % 12 - 6;
const names = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

export function noteName(hz) {
  const midi = Math.round(69 + 12 * Math.log2(hz / 440));
  return names[midi % 12] + (Math.floor(midi / 12) - 1);
}

// Preserve the recording's tuning, even at fractional playback speeds.
// Fold the fundamental into a register with room for an octave accent.
function fundamental(pitch, speed) {
  let hz = 440 * 2 ** ((pitch - 33) / 12) * speed;
  while (hz < 36) hz *= 2;
  while (hz >= 72) hz *= 0.5;
  return hz;
}

// With no drum transients to mark the rhythm, follow sustained harmony
// over a half bar. Exclude both edges where the FFT spans two chords.
function heldPitch({ lowPitch, lowWeight, fps, tuning }, start, stop) {
  const first = Math.max(0, Math.round(start * fps) + 2);
  const last = Math.min(lowPitch.length, Math.round(stop * fps) - 1);
  if (last - first < 4) return null;
  const score = new Float64Array(12), bend = new Float64Array(12);
  for (let i = first; i < last; i++) {
    const key = lowPitch[i] - tuning;
    const nearest = Math.round(key);
    const pc = nearest % 12;
    score[pc] += lowWeight[i];
    bend[pc] += lowWeight[i] * (key - nearest);
  }
  const best = Math.max(...score);
  const support = best / (last - first);
  if (support < 0.1) return null;
  const pc = score.indexOf(best);
  return { pitch: pc + tuning + bend[pc] / best, strength: clamp(support / 0.45) };
}

// Track changes that happen between bass attacks. Keep the oscillator in
// its current octave through vibrato and pitch-class boundaries. A large
// leap must survive a second analysis frame before we slide to it.
function contour(harmony, start, stop, first, hz, upper) {
  const { fps, pitch, strength } = harmony;
  const duration = stop - start;
  if (duration < 0.14) return null;
  let current = hz;
  let last = pitch[first];
  let curve;
  const octave = upper ? 2 : 1;
  for (let i = first + 1; i < pitch.length && i / fps < stop - 0.03; i++) {
    const delta = distance(pitch[i], last);
    if (Math.abs(delta) < 0.07) continue;
    if (Math.abs(delta) > 0.75 && (strength[i] < 0.25 || i + 1 === pitch.length ||
        Math.abs(distance(pitch[i + 1], pitch[i])) > 0.75)) continue;
    const previous = current;
    current *= 2 ** (delta / 12);
    if (current < 31 * octave) current *= 2;
    if (current > 84 * octave) current *= 0.5;
    const position = (i / fps - start) / duration;
    const lead = position - 1 / (fps * duration);
    if (!curve) curve = [0, hz];
    if (lead > curve.at(-2) + 0.0001) curve.push(lead, previous);
    curve.push(position, current);
    last = pitch[i];
  }
  return curve;
}

export function newLoop(take) {
  return { take, notes: [], pumps: [], sections: [], origin: null };
}

// Vary the rhythm and octave accents without changing the drum arrangement.
export function loopBar(loop, { track, grid, map, bar, activity, section, density,
  ref, slots, end, planned, audible }) {
  const { sampleRate, harmony } = track;
  const { beats, speed } = map;
  const { take } = loop;
  const division = map.division * 2;
  const count = division * beats;
  const frame = t => Math.round(t * sampleRate);
  const time = step => {
    if (step >= count) return end;
    const i = step >> 1;
    return step % 2 ? (slots[i].at + (slots[i + 1]?.at ?? end)) / 2 : slots[i].at;
  };
  const live = t => t >= 0 && audible(t, 'perc');
  if (!slots.some(s => live(s.at))) return;

  const before = section.levels[bar - 1] || 0;
  const after = section.levels[bar + 1] || 0;
  const level = section.levels[bar];
  if (loop.origin === null || before < 0.14 * section.normal || !loop.sections[bar - 1]) loop.origin = bar;
  const index = bar - loop.origin;
  const phase = index % 8;
  const turn = Math.floor(index / 8);
  const pick = (3 * turn + take) % 8;
  const rise = level > 1.36 * before && activity > 0.64;
  const build = after > 1.3 * level || phase === 7;
  const drop = rise || phase === 0 || phase === 4;
  const quiet = activity < 0.51 || (phase === 6 && !rise);
  const fill = build || phase === 3;
  const sectionName = build ? 'Build' : quiet ? 'Glide' : drop ? 'Drop' : fill ? 'Fill' : 'Bounce';
  loop.sections[bar] = sectionName;

  // One pump per kick. Include a detected kick even when it was too
  // strong to need another sample. A double-trigger must not double the dip.
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (s.kick > 0.6 && s.snare < 0.74 && live(s.at)) loop.pumps.push(frame(s.at));
  }

  if (!harmony) return;
  const at = t => clamp(Math.round(t * harmony.fps), 0, harmony.pitch.length - 1);
  const pitchAt = t => harmony.pitch[at(t)];
  const held = grid.tonal && harmony.lowPitch ? [] : null;
  if (held) {
    const middle = beats === 4 ? 2 * division : count;
    const first = heldPitch(harmony, time(0), time(middle));
    const second = middle < count ? heldPitch(harmony, time(middle), end) : null;
    // A decaying chord may disappear under the melody. Only carry its
    // pitch within this bar, and release it on a clear new low note.
    held.push(first, first && (!second || second.strength < 0.36) ? first : second);
  }
  const punches = new Map();
  const insert = (step, accent, upper = false, short = false) => {
    if (step < 0 || step >= count || !live(time(step))) return;
    if (end - time(step) < 0.068 * speed) return;
    if ((punches.get(step)?.accent || 0) >= accent) return;
    punches.set(step, { step, accent, upper, short });
  };
  const push = 0.7 * density + 0.22 * Math.min(activity, 1);
  const upbeat = 4; // second eighth or late triplet
  for (let beat = 0; beat < beats; beat++) {
    const start = beat * division;
    const last = beat === beats - 1;
    const motif = ((pick < 4 ? beat : beats - beat - 1) + pick + (phase % 4) * 2) % 4;
    const here = time(start);
    const change = !held && Math.abs(distance(pitchAt(here + 0.064), pitchAt(here - 0.084))) > 0.86;
    const strong = beat === 0 || (beat === 2 && beats === 4 && !grid.halfTime);
    if (strong || change || (fill && push > 0.47)) {
      insert(start, beat === 0 ? 1 : 0.88);
    }
    if (quiet && !build) continue;
    if (held) {
      // Rotate a single answer or a pair of answers every two bars.
      // The two remaining takes in 3/4 play all upbeats or leave them open.
      const position = (beat + Math.floor(phase / 2)) % beats;
      const reply = pick >= 2 * beats ? pick === 2 * beats :
        position === pick % beats || (pick >= beats && position === (pick + 1) % beats);
      if (push > 0.31 && reply) insert(start + upbeat, 0.76, !grid.phrased && motif === 3);
      if (push > 0.61 && motif === 1) insert(start + 2, 0.72, true, true);
      continue;
    }
    if (push > 0.16 && (!strong || motif === 0)) {
      const answer = pick >= 4 && motif === 1 && division === 8 ? 6 : upbeat;
      insert(start + answer, 0.82, motif === 0 || motif === 3);
    }
    if (push > 0.46 && (motif === 1 || (drop && last))) {
      insert(start + 2, 0.75, motif === 1, true);
    }
    if (push > 0.54 && (motif === 2 || (fill && last))) {
      insert(start + division - 2, 0.86, !last);
    }
    if (fill && last && push > 0.46) {
      for (let j = 2; j < division; j += 2) insert(start + j, 0.8 + 0.02 * j, j % 4 === 2, true);
    } else if (push > 0.74 && (motif === 3 || last)) {
      insert(start + division - 1, 0.77, true, true);
    }
  }
  for (const hit of planned) {
    if (hit.instrument === 'kick' && (!quiet || hit.step === 0) &&
        (hit.step % division === 0 || push > 0.38)) insert(hit.step, hit.step === 0 ? 1 : 0.89);
  }

  const pattern = [...punches.values()].sort((a, b) => a.step - b.step);
  // Let the synth breathe before a drop. The recording keeps playing.
  const cutoff = build ? time(count - division / 2) : end;
  for (let j = 0; j < pattern.length; j++) {
    const { step, accent, upper, short } = pattern[j];
    const start = time(step);
    const next = time(pattern[j + 1]?.step ?? count);
    const maxSteps = quiet ? division * 2 : short ? 2 : drop ? division : division + 2;
    const sustain = quiet ? 0.97 : short ? 0.73 : fill ? 0.81 : 0.92;
    let stop = start + sustain * (Math.min(next, time(step + maxSteps)) - start);
    stop = Math.min(stop, section.tail, track.duration, cutoff);
    if (grid.spans?.length) {
      const span = grid.spans.find(([lo, hi]) => start >= lo && start < hi);
      if (span) stop = Math.min(stop, span[1]);
    }
    if ((stop - start) / speed < 0.035) continue;
    const chord = held?.[beats === 4 && step >= 2 * division ? 1 : 0];
    if (held && !chord) continue;
    let t = start + Math.min(0.082, (stop - start) * 0.42);
    // The first few frames under a kick can still belong to the previous
    // chord. Check the settled pitch after the attack on strong beats.
    if (!held && step % (2 * division) === 0 && harmony.lowPitch) {
      const settled = start + Math.min(0.32, map.beat * 0.5, (stop - start) * 0.8);
      if (settled > t && harmony.strength[at(settled)] > 0.45 &&
          Math.abs(distance(pitchAt(settled), pitchAt(settled + 0.1))) < 0.6) t = settled;
    }
    const base = chord?.pitch ?? pitchAt(t);
    const hz = fundamental(base, speed) * (upper ? 2 : 1);
    const curve = held ? null : contour(harmony, start, stop, at(t), hz, upper);
    const previous = loop.notes.at(-1);
    const join = previous && start - previous.end / sampleRate < 0.087 * speed;
    const interval = join ? Math.abs(12 * Math.log2(previous.to / hz)) : 0;
    const glide = !held && interval > 0.35 && interval < 8.5 && (stop - start) / speed > 0.105 &&
      (upper || fill || (bar + j + take) % 3 === 1);
    const level = chord?.strength ?? clamp(harmony.strength[at(t)]);
    const gain = ref * accent * (upper ? 0.74 : 1) * (held ? 0.48 + 0.42 * level : 0.73 + 0.27 * level);
    loop.notes.push({
      frame: frame(start), end: frame(stop), bar, step, hz, gain,
      from: glide ? previous.to : hz, to: curve?.at(-1) ?? hz, curve,
      drive: (held ? 0.18 : quiet ? 0.26 : drop ? 0.60 : 0.46) + 0.06 * (j % 3),
      slide: !!glide, upper
    });
  }
}

export function finishLoop(loop, delta, length) {
  const move = events => events.map(e => ({ ...e, frame: e.frame + delta, end: Math.min(length, e.end + delta) }))
    .filter(e => e.frame >= 0 && e.end > e.frame);
  loop.notes = move(loop.notes);
  // Adjacent bars can have slightly different detected push or pull.
  // Let the previous envelope finish before the next attack starts.
  for (let i = 1; i < loop.notes.length; i++) {
    const last = loop.notes[i - 1];
    last.end = Math.min(last.end, loop.notes[i].frame);
  }
  loop.pumps = loop.pumps.map(p => p + delta).filter(p => p >= 0 && p < length);
  return loop;
}
