// Spectral flatness of the high band helps separate noisy wires and metal
// from pitched guitar and piano attacks with a similar amplitude envelope.
const SIZE = 2048;
const reverse = new Uint16Array(SIZE);
const cos = new Float64Array(SIZE / 2);
const sin = new Float64Array(SIZE / 2);
const hann = new Float32Array(SIZE);
for (let i = 0; i < SIZE; i++) {
  const phase = 2 * Math.PI * i / SIZE;
  reverse[i] = (reverse[i >> 1] >> 1) | ((i & 1) * (SIZE / 2));
  hann[i] = 0.5 - 0.5 * Math.cos(phase);
  if (i < SIZE / 2) {
    cos[i] = Math.cos(phase);
    sin[i] = -Math.sin(phase);
  }
}

export function transform(pcm) {
  const re = new Float32Array(SIZE), im = new Float32Array(SIZE);
  const run = start => {
    im.fill(0);
    for (let i = 0; i < SIZE; i++) re[reverse[i]] = (pcm[start + i] || 0) * hann[i];
    for (let n = 2; n <= SIZE; n *= 2) {
      const half = n / 2, stride = SIZE / n;
      for (let base = 0; base < SIZE; base += n) {
        for (let i = base, k = 0; i < base + half; i++, k += stride) {
          const j = i + half;
          const r = cos[k] * re[j] - sin[k] * im[j];
          const f = sin[k] * re[j] + cos[k] * im[j];
          re[j] = re[i] - r;
          im[j] = im[i] - f;
          re[i] += r;
          im[i] += f;
        }
      }
    }
  };
  return { re, im, run };
}

export function flatnessMeter(pcm, rate) {
  const { re, im, run } = transform(pcm);
  const lo = Math.ceil(4000 * SIZE / rate);
  const hi = Math.min(Math.floor(12000 * SIZE / rate), SIZE / 2);
  return start => {
    run(start);
    let arithmetic = 0, geometric = 0;
    for (let i = lo; i < hi; i++) {
      const amp = Math.sqrt(re[i] * re[i] + im[i] * im[i]) + 1e-10;
      arithmetic += amp;
      geometric += Math.log(amp);
    }
    return Math.exp(geometric / (hi - lo)) * (hi - lo) / arithmetic;
  };
}

// On a drumless recording a new string or piano attack can be clearer
// in the spectrum than in any individual amplitude band. Compare against
// the strongest adjacent bin 30 ms earlier so vibrato scores very little.
export function spectralFlux(pcm, rate, hop, level) {
  const { re, im, run } = transform(pcm);
  const hi = Math.min(SIZE / 2, Math.round(14000 * SIZE / rate));
  const count = Math.ceil(pcm.length / (2 * hop));
  const flux = new Float32Array(count);
  const history = Array.from({ length: 3 }, () => new Float32Array(hi + 1));
  const current = new Float32Array(hi + 1);
  const scale = 0.28 / level;
  for (let i = 0; i < count; i++) {
    run(i * 2 * hop - SIZE / 2);
    const past = history[i % 3];
    let sum = 0;
    for (let k = 3; k < hi; k++) {
      const magnitude = Math.sqrt(re[k] ** 2 + im[k] ** 2);
      const value = Math.log1p(scale * magnitude);
      const diff = value - Math.max(past[k - 1], past[k], past[k + 1]);
      if (diff > 0) sum += diff * Math.sqrt(diff);
      current[k] = value;
    }
    past.set(current);
    if (i >= 3) flux[i] = sum;
  }
  return flux;
}
