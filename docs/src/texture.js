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

export function flatnessMeter(pcm, rate) {
  const re = new Float32Array(SIZE), im = new Float32Array(SIZE);
  const lo = Math.ceil(4000 * SIZE / rate);
  const hi = Math.min(Math.floor(12000 * SIZE / rate), SIZE / 2);
  return start => {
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
    let arithmetic = 0, geometric = 0;
    for (let i = lo; i < hi; i++) {
      const amp = Math.sqrt(re[i] * re[i] + im[i] * im[i]) + 1e-10;
      arithmetic += amp;
      geometric += Math.log(amp);
    }
    return Math.exp(geometric / (hi - lo)) * (hi - lo) / arithmetic;
  };
}
