// Offline synthesis and song edits run in the worker, in playback frames.
// The identical routines are used for the player, master and isolated WAVs.
const TAU = Math.PI * 2;
const CONTROL = 32;
const SIZE = 4096;
const mask = SIZE - 1;
const clamp = x => Math.min(1, Math.max(0, x));
const smooth = x => x * x * (3 - 2 * x);

function wave(shape) {
  return Float32Array.from({ length: SIZE }, (_, i) => shape(TAU * i / SIZE));
}

// Keep a solid fundamental under an octave and a phase-modulated upper
// voice. Its harmonics carry the rhythm on speakers that cannot play sub.
const sine = wave(Math.sin);
const body = wave(p => 0.82 * Math.sin(p) + 0.30 * Math.sin(2 * p) + 0.14 * Math.sin(3 * p));
const grit = wave(p => Math.tanh(1.5 * Math.sin(p) +
  0.89 * Math.sin(2 * p + 0.75 * Math.sin(3 * p)) +
  0.57 * Math.sin(3 * p + 1.4 * Math.sin(2 * p)) + 0.26 * Math.sin(7 * p)));
const edge = wave(p => Math.sin(2 * p + 1.7 * Math.sin(3 * p)) + 0.4 * Math.sin(5 * p));
// Two positions of a moving formant. Emphasize different harmonics rather
// than detuning the sub or boosting the song's already busy bottom octave.
const growl = wave(p => 0.68 * Math.sin(4 * p + 1.4 * Math.sin(p)) +
  0.54 * Math.sin(6 * p + 0.63 * Math.sin(3 * p)) + 0.36 * Math.sin(8 * p));
const bright = wave(p => 0.77 * Math.sin(7 * p + 1.1 * Math.sin(2 * p)) +
  0.43 * Math.sin(11 * p + 0.9 * Math.sin(3 * p)) + 0.24 * Math.sin(14 * p));

// A single control-rate envelope shared by the kit, bass and song. Merge
// coincident kicks with a maximum so they don't punch a second hole.
function sidechain(length, rate, frames) {
  const curve = new Float32Array(Math.ceil(length / CONTROL) + 2);
  const scale = rate / CONTROL;
  for (const frame of frames) {
    const pos = frame / CONTROL;
    const first = Math.max(0, Math.floor(pos - scale * 0.006));
    const end = Math.min(curve.length, Math.ceil(pos + scale * 0.172));
    for (let j = first; j < end; j++) {
      const t = (j - pos) / scale;
      const level = t < 0 ? smooth(clamp(1 + t / 0.006)) : 1 - smooth(clamp((t - 0.018) / 0.154));
      if (level > curve[j]) curve[j] = level;
    }
  }
  return curve;
}

function voice(note, start, end, rate, source, bass, pump, space) {
  const length = end - start;
  if (length <= 1) return;
  const duration = length / rate;
  const slide = Math.min(0.083, duration * 0.43);
  const release = Math.min(0.046, duration * 0.32);
  const attack = Math.min(0.006, duration * 0.16);
  const count = Math.ceil(length / CONTROL);
  const controls = new Float32Array((count + 1) * 4);
  let phase = 0, dot = 0, cross = 0;
  const { curve } = note;
  let point = 0;
  const [left, right = left] = source;
  for (let i = 0; i <= count; i++) {
    const j = Math.min(i * CONTROL, length), t = j / rate;
    const sustain = smooth(clamp(t / attack)) * smooth(clamp((duration - t) / release));
    let target = note.hz;
    if (curve) {
      const f = j / length;
      while (point + 2 < curve.length && f >= curve[point + 2]) point += 2;
      target = curve[point + 1];
      if (point + 2 < curve.length) {
        const bend = smooth((f - curve[point]) / (curve[point + 2] - curve[point]));
        target += bend * (curve[point + 3] - target);
      }
    }
    const pitch = target + (note.from - target) * (1 - smooth(clamp(t / slide)));
    const transient = note.slide ? 1 : 1 + (0.11 + 0.23 * note.drive) * Math.exp(-178 * t);
    const k = Math.floor((start + j) / CONTROL);
    const attackTone = Math.exp(-16 * t);
    const sweep = 0.5 + 0.5 * Math.cos(TAU * t / duration * (duration > 0.48 ? 2 : 1));
    const index = i * 4;
    controls[index] = pitch * transient * SIZE / rate;
    controls[index + 1] = 1.12 * note.gain * sustain * (0.88 + 0.28 * attackTone) * (1 - 0.61 * pump[k]);
    controls[index + 2] = note.drive * (0.61 + 0.39 * attackTone);
    controls[index + 3] = 0.68 * sweep + 0.32 * attackTone;
    if (space) space[k] = Math.max(space[k], sustain);

    // Estimate the phase of a matching low note in the actual recording.
    // Starting the sub in phase avoids random cancellations on sustained bass.
    if (i && t <= 0.17 && j < length) {
      phase += CONTROL * (controls[index - 4] + controls[index]) * 0.5;
      const value = left[start + j] + right[start + j];
      dot += value * sine[Math.floor(phase) & mask];
      cross += value * sine[(Math.floor(phase) + SIZE / 4) & mask];
    }
  }
  phase = SIZE * (1 + Math.atan2(cross, dot) / TAU);
  let upper = phase;
  for (let i = 0; i < count; i++) {
    const first = start + i * CONTROL, n = Math.min(end - first, CONTROL);
    const index = i * 4;
    let inc = controls[index], gain = controls[index + 1], color = controls[index + 2];
    let sweep = controls[index + 3];
    const dPitch = (controls[index + 4] - inc) / n;
    const dLevel = (controls[index + 5] - gain) / n;
    const dColor = (controls[index + 6] - color) / n;
    const dSweep = (controls[index + 7] - sweep) / n;
    for (let j = 0; j < n; j++) {
      const p = phase & mask;
      const u = upper & mask;
      const rasp = growl[u] + sweep * (bright[u] - growl[u]);
      const sample = body[p] + color * (grit[p] - body[p] + 0.28 * edge[u] + 0.77 * note.drive * rasp);
      bass[first + j] = sample * gain;
      phase += inc;
      upper += inc * 1.004;
      inc += dPitch;
      gain += dLevel;
      color += dColor;
      sweep += dSweep;
    }
  }
}

// A cut always reads the untouched recording. Fade the boundaries and the
// internal retriggers, and land back at the exact outgoing sample position.
function applyCut(out, input, edit, speed, rate, chaos) {
  const start = Math.max(0, Math.round(edit.frame / speed));
  const end = Math.min(input.length, Math.round(edit.end / speed));
  const n = end - start;
  if (n < 2) return;
  const type = edit.type;
  const fade = Math.min(rate * 0.007, n / 8);
  const amount = clamp(chaos * 1.27);
  for (let i = 0; i < n; i++) {
    const f = i / n;
    let pos = i, amp = 1, edge = Math.min(i, n - i - 1);
    if (type === 'Tape stop') {
      pos = i * (1 - 0.5 * f);
      amp = 1 - smooth(f);
    } else if (type === 'Slowdown') {
      pos = i * 0.5;
    } else if (type === 'Reverse') {
      pos = n - i - 1;
    } else if (type === 'Chop') {
      const pulse = (f * 6) % 1;
      amp = smooth(clamp((0.65 - pulse) * 8)) * smooth(clamp(pulse * 12));
    } else {
      const parts = type === 'Rush' ? (f < 0.5 ? 4 : f < 0.75 ? 8 : 16) :
        type === 'Octave' ? 2 : 4;
      const slice = Math.floor(f * parts);
      const local = f * parts - slice;
      edge = Math.min(edge, (n / parts) * Math.min(local, 1 - local));
      if (type === 'Scatter') {
        const index = [2, 0, 3, 1][slice];
        pos = (index + (slice % 2 ? 1 - local : local)) * n / 4;
      } else if (type === 'Octave') {
        // Exact integer positions keep the anti-alias filter centered
        // for odd lengths and at floating-point slice boundaries.
        pos = (2 * i) % n;
      } else pos = local * n / parts;
    }
    const frame = start + Math.min(n - 1, Math.max(0, pos));
    const a = Math.floor(frame);
    let x = input[a] + (frame - a) * (input[Math.min(a + 1, end - 1)] - input[a]);
    if (type === 'Octave') {
      x = (2 * x + input[Math.max(start, a - 1)] + input[Math.min(a + 1, end - 1)]) * 0.25;
    }
    const wet = amount * smooth(clamp(edge / fade));
    out[start + i] += wet * (amp * x - input[start + i]);
  }
}

// A centered moving average makes space in the bottom octave without
// delaying the stereo recording. The carve opens only around bass notes.
function duck(channel, rate, space, pump, chaos) {
  const radius = Math.round(rate * 0.0022);
  const scale = 1 / (2 * radius + 1);
  const history = new Float32Array(radius + 1);
  let sum = 0;
  for (let j = 0; j < radius && j < channel.length; j++) sum += channel[j];
  for (let i = 0; i < channel.length; i += CONTROL) {
    const k = Math.floor(i / CONTROL);
    const n = Math.min(channel.length, i + CONTROL);
    const slope = (pump[k + 1] - pump[k]) / CONTROL;
    const depth = (space[k + 1] - space[k]) / CONTROL;
    let amount = pump[k], carve = space[k];
    for (let j = i; j < n; j++) {
      const h = j % history.length;
      sum += (channel[j + radius] || 0) - history[h];
      const v = history[h] = channel[j];
      channel[j] = (v - scale * sum * carve * 0.86 * chaos) * (1 - amount * 0.40 * chaos);
      amount += slope;
      carve += depth;
    }
  }
}

export function renderLoop(song, rate, speed, loop, hits, muted = [], withEdits = true) {
  if (!loop) return { bed: song, bass: null };
  const length = song[0].length;
  const kicks = loop.pumps.map(x => x / speed);
  if (!muted.includes('kick')) {
    for (const h of hits) if (h.instrument === 'kick') kicks.push(h.frame);
  }
  const pump = sidechain(length, rate, kicks);
  const space = new Float32Array(pump.length);
  const bass = new Float32Array(length);
  if (!muted.includes('bass')) {
    for (const note of loop.notes) {
      const start = Math.round(note.frame / speed);
      const end = Math.min(length, Math.round(note.end / speed));
      voice(note, start, end, rate, song, bass, pump, space);
    }
  }
  if (!loop.chaos || !withEdits) return { bed: song, bass };
  const bed = song.map(source => {
    const out = source.slice();
    for (const edit of loop.edits) applyCut(out, source, edit, speed, rate, loop.chaos);
    duck(out, rate, space, pump, loop.chaos);
    return out;
  });
  return { bed, bass };
}
