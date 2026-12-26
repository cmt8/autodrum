import { transform } from './texture.js';

// Follow the low register in *source* time. Pitch is continuous, in
// semitones relative to C, so varispeed and detuned instruments stay aligned.
const FPS = 20;
const TAU = 2 * Math.PI;
const wrap = n => ((n % 12) + 12) % 12;
const distance = (a, b) => wrap(a - b + 6) - 6;

// Three cascaded box filters suppress high frequencies before decimation.
// At 44.1 kHz the existing 2048-point Hann window now spans 372 ms.
function reduce(pcm, factor) {
  const output = new Float32Array(Math.ceil(pcm.length / factor));
  const a = new Float64Array(factor), b = new Float64Array(factor);
  let s = 0, t = 0, u = 0, j = 0;
  for (let i = 0; i < pcm.length; i++) {
    s += pcm[i] - (i < factor ? 0 : pcm[i - factor]);
    t += s - a[j];
    u += t - b[j];
    a[j] = s;
    b[j] = t;
    if (++j === factor) {
      output[Math.floor(i / factor)] = u / (factor ** 3);
      j = 0;
    }
  }
  return output;
}

function spectra(pcm, sampleRate, level) {
  const factor = Math.max(1, Math.round(sampleRate / 5512.5));
  const rate = sampleRate / factor;
  const { run, re, im } = transform(reduce(pcm, factor));
  const spacing = rate / re.length;
  const lo = Math.max(3, Math.round(30 / spacing));
  const hi = Math.min(re.length / 2 - 3, Math.ceil(1100 / spacing));
  const amplitude = new Float32Array(hi + 3);
  const frames = [];
  for (let i = 0; i < pcm.length * FPS / sampleRate; i++) {
    run(Math.round(i * rate / FPS) - re.length / 2);
    let max = 0;
    for (let k = lo - 2; k <= hi + 2; k++) {
      amplitude[k] = Math.sqrt(re[k] ** 2 + im[k] ** 2) * 4 / re.length;
      max = Math.max(max, amplitude[k]);
    }
    const floor = Math.max(level * 0.016, max * 0.065);
    const peaks = [];
    for (let k = lo; k <= hi; k++) {
      const v = amplitude[k];
      if (v < floor || amplitude[k - 1] >= v || amplitude[k + 1] > v) continue;
      // Interpolate between bins in log magnitude. Rounding the FFT bin
      // itself can miss the nearest semitone at the bottom of the bass range.
      const l = Math.log((amplitude[k - 1] + 1e-12) / v);
      const r = Math.log((amplitude[k + 1] + 1e-12) / v);
      const frequency = (k + 0.5 * (l - r) / (l + r || -1)) * spacing;
      const pitch = 69 + 12 * Math.log2(frequency / 440);
      const shoulder = (amplitude[k - 2] + amplitude[k + 2]) / (2 * v);
      const weight = Math.max(0, 1 - 0.92 * shoulder) * (v / (max + 0.09 * level)) ** 0.7;
      if (weight > 0.11) peaks.push({ pitch, frequency, weight });
    }
    frames.push(peaks);
  }
  return frames;
}

// A loud kick sweeps through many notes. A pitched bass sound tends to
// stay near the same frequency in neighboring windows, even under the kick.
function tune(frames) {
  let x = 0, y = 0, total = 0;
  for (let i = 0; i < frames.length; i++) {
    for (const p of frames[i]) {
      let support = 0;
      for (const shift of [-3, -2, 2, 3]) {
        const nearby = frames[i + shift];
        if (!nearby) continue;
        let best = 0;
        for (const q of nearby) {
          const diff = Math.abs(q.pitch - p.pitch);
          if (diff < 0.8) best = Math.max(best, Math.min(1, q.weight * 2) * (1 - diff / 0.8));
        }
        support += best;
      }
      p.confidence = p.weight * (0.08 + 0.23 * support) ** 1.5;
      const w = p.confidence ** 2;
      x += w * Math.cos(TAU * p.pitch);
      y += w * Math.sin(TAU * p.pitch);
      total += w;
    }
  }
  return Math.hypot(x, y) > 0.25 * total ? Math.atan2(y, x) / TAU : 0;
}

// A bright sub can put its strongest peak a twelfth above its fundamental.
// Look for all three partials together, even just before/after a loud kick.
// Discount the overtone as a bass candidate but keep its harmonic vote.
function overtone(frames, i, pitch) {
  let support = 0;
  for (const index of [i, i - 2, i + 2, i - 3, i + 3]) {
    if (!frames[index]) continue;
    let first = 0, second = 0, third = 0;
    for (const other of frames[index]) {
      const diff = pitch - other.pitch;
      if (diff < -0.5) break;
      if (Math.abs(diff - 19.02) < 0.63) first = other.confidence;
      if (Math.abs(diff - 7.02) < 0.63) second = other.confidence;
      if (Math.abs(diff) < 0.5) third = other.confidence;
    }
    if (first > 0.20 && second > 0.16 && third > 0.22) {
      support = Math.max(support, Math.min(0.8, 2.6 * Math.sqrt(first * second)));
      if (support === 0.8) break;
    }
  }
  return support;
}

function pitchVotes(frames, tuning) {
  const votes = new Float32Array(frames.length * 12);
  const total = new Float64Array(12);
  const low = new Float32Array(12), tones = new Float32Array(12);
  for (const [i, peaks] of frames.entries()) {
    low.fill(0);
    tones.fill(0);
    for (const { frequency, pitch, confidence } of peaks) {
      const key = pitch - tuning;
      const nearest = Math.round(key);
      const pc = wrap(nearest);
      const strength = confidence * (1 - 0.55 * Math.abs(key - nearest));
      if (frequency < 180) {
        const third = frequency < 84 ? 0 : overtone(frames, i, pitch);
        // Above B2 the first guitar overtones compete with the bass.
        low[pc] = Math.max(low[pc], strength * (1 - third) * Math.min(1, (126 / frequency) ** 5));
      }
      tones[pc] += strength * Math.min(1, 450 / frequency);
    }
    for (let p = 0; p < 12; p++) {
      const fifth = tones[(p + 7) % 12];
      const third = Math.max(tones[(p + 3) % 12], tones[(p + 4) % 12]);
      const v = 2.85 * low[p] + 0.6 * tones[p] + 0.25 * fifth + 0.13 * third;
      votes[i * 12 + p] = v;
      total[p] += v;
    }
  }
  const strongest = Math.max(...total);
  const prior = total.map(x => 0.042 * x / (strongest || 1));
  return { votes, prior, root: strongest > 0 ? total.indexOf(strongest) : 7 };
}

// Choose one path through competing notes. Isolated transients and higher
// harmonics have to outweigh the cost of leaving and returning to a note.
function trace(votes, prior, root) {
  const size = votes.length / 12;
  const links = new Uint8Array(votes.length);
  let prev = new Float64Array(12), next = new Float64Array(12);
  for (let i = 0; i < size; i++) {
    for (let p = 0; p < 12; p++) {
      let best = prev[p], from = p;
      for (let j = 0; j < 12; j++) {
        if (prev[j] - 1.65 > best) { best = prev[j] - 1.65; from = j; }
      }
      next[p] = best + votes[12 * i + p] + prior[p];
      links[12 * i + p] = from;
    }
    [prev, next] = [next, prev];
  }
  const path = new Uint8Array(size);
  let note = prev[root] === 0 ? root : prev.indexOf(Math.max(...prev));
  for (let i = size - 1; i >= 0; i--) {
    path[i] = note;
    note = links[i * 12 + note];
  }
  return path;
}

export function analyzeHarmony(pcm, sampleRate, level) {
  const frames = spectra(pcm, sampleRate, level);
  const tuning = tune(frames);
  const { votes, prior, root } = pitchVotes(frames, tuning);
  const path = trace(votes, prior, root);
  const pitch = new Float32Array(path.length), strength = new Float32Array(path.length);
  const lowPitch = new Float32Array(path.length), lowWeight = new Float32Array(path.length);
  for (let i = 0; i < path.length; i++) {
    // Save the lowest stable partial separately. A quiet instrument may
    // carry the harmony even when a much louder melody wins the pitch path.
    const low = frames[i].find(p => p.confidence >= 0.075 && p.frequency < 260);
    if (low) {
      lowPitch[i] = low.pitch;
      lowWeight[i] = (0.5 + 0.5 * low.confidence) * Math.min(1, (160 / low.frequency) ** 2);
    }
    // Retain real bends and vibrato in a clear fundamental. In dense
    // or noisy passages defer to the track's tuning and the stable path.
    const target = path[i] + tuning;
    let sum = 0, weight = 0;
    for (let j = Math.max(0, i - 1); j <= Math.min(path.length - 1, i + 1); j++) {
      for (const p of frames[j]) {
        const d = distance(p.pitch, target);
        if (p.frequency >= 180 || Math.abs(d) > 0.76) continue;
        const w = p.confidence ** 2;
        sum += d * w;
        weight += w;
      }
    }
    pitch[i] = target + sum / (weight + 0.045);
    strength[i] = Math.min(1, votes[i * 12 + path[i]]);
  }
  return { pitch, strength, lowPitch, lowWeight, fps: FPS, tuning, root };
}
