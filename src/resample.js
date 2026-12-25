// Windowed-sinc varispeed. The song is pitched up and shortened together.
// Center the filter on the requested source frame (no start delay) and
// suppress frequencies that would fold back into the audible band.
const TAPS = 40;
const HALF = TAPS / 2;
const PHASES = 100; // Speed controls operate in whole percentage points.

function filters(speed) {
  const cutoff = 0.925 / speed;
  return Array.from({ length: PHASES }, (_, phase) => {
    const taps = new Float64Array(TAPS);
    let sum = 0;
    for (let j = 0; j < TAPS; j++) {
      const x = j - HALF + 1 - phase / PHASES;
      const angle = Math.PI * x;
      const window = 0.42 + 0.5 * Math.cos(angle / HALF) + 0.08 * Math.cos(2 * angle / HALF);
      taps[j] = window * (x ? Math.sin(angle * cutoff) / angle : cutoff);
      sum += taps[j];
    }
    return taps.map(w => w / sum);
  });
}

export function speedUp(channels, speed) {
  if (speed === 1) return channels;
  const increment = Math.round(speed * PHASES);
  if (!(speed > 1 && speed <= 1.5) || Math.abs(speed - increment / PHASES) > 1e-9) {
    throw new RangeError('Choose a speed between 1.00× and 1.50×.');
  }
  const table = filters(speed);
  const length = Math.round(channels[0].length / speed);
  return channels.map(source => {
    const out = new Float32Array(length);
    let index = 1 - HALF, phase = 0;
    for (let i = 0; i < length; i++) {
      const taps = table[phase];
      let sum = 0;
      const from = Math.max(0, -index), to = Math.min(TAPS, source.length - index);
      for (let j = from; j < to; j++) sum += taps[j] * source[index + j];
      out[i] = sum;
      phase += increment;
      index += phase >= PHASES * 2 ? 2 : 1;
      phase %= PHASES;
    }
    return out;
  });
}

export function playbackHits(hits, speed) {
  return speed === 1 ? hits : hits.map(h => ({ ...h, frame: Math.round(h.frame / speed) }));
}
