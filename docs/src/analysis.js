import { estimateGrid } from './tempo.js';
import { tracePulse } from './pulse.js';
import { flatnessMeter, spectralFlux } from './texture.js';
import { analyzeHarmony } from './harmony.js';
import { phraseClock } from './phrasing.js';

const clamp = x => Math.max(0, Math.min(1, x));
const EPS = 1e-8;

function percentile(array, q) {
  const sorted = array.slice().sort();
  return sorted[Math.floor((sorted.length - 1) * q)] || 0;
}

// Two cascaded constant-peak-gain bandpass biquads, reduced to RMS frames.
// Keep only the envelopes to bound memory independently of the number of filters.
function envelope(x, rate, hop, frequency, q) {
  const frames = new Float32Array(Math.ceil(x.length / hop));
  const angle = 2 * Math.PI * frequency / rate;
  const a = Math.sin(angle) / (2 * q);
  const b0 = a / (1 + a), a1 = -2 * Math.cos(angle) / (1 + a), a2 = (1 - a) / (1 + a);
  let u = 0, v = 0, w = 0, z = 0;
  for (let f = 0, i = 0; f < frames.length; f++) {
    const end = Math.min(x.length, i + hop);
    let sum = 0;
    while (i < end) {
      const sample = x[i++];
      let value = sample;
      if (frequency) {
        const p = b0 * sample + u;
        u = v - a1 * p;
        v = -b0 * sample - a2 * p;
        value = b0 * p + w;
        w = z - a1 * value;
        z = -b0 * p - a2 * value;
      }
      sum += value * value;
    }
    frames[f] = Math.sqrt(sum / hop);
  }
  return frames;
}

export function waveform(x) {
  const count = Math.min(8192, Math.floor(x.length / 8));
  const peaks = new Float32Array(count);
  for (let i = 0, s = 0; i < count; i++) {
    let peak = 0, end = Math.floor((i + 1) * x.length / count);
    while (s < end) peak = Math.max(peak, Math.abs(x[s++]));
    peaks[i] = peak;
  }
  return peaks;
}

function novelty(bands, level) {
  const flux = new Float32Array(bands[0].length);
  const weights = [1.5, 1.1, 0.9, 1, 0.73];
  bands.forEach((band, b) => {
    const scale = Math.max(level * 0.038, percentile(band, 0.96));
    let prev = 0, follow = 0;
    for (let i = 0; i < flux.length; i++) {
      const value = Math.log1p(8 * band[i] / scale);
      const rise = Math.max(0, value - Math.max(follow, prev * 0.88));
      flux[i] += weights[b] * rise;
      follow = Math.max(follow * 0.86, value);
      prev = value;
    }
  });
  // Suppress the noise floor and sustained modulation in each 170 ms window.
  const prefix = new Float64Array(flux.length + 1);
  for (let i = 0; i < flux.length; i++) prefix[i + 1] = prefix[i] + flux[i];
  for (let i = 0; i < flux.length; i++) {
    const average = (prefix[Math.min(i + 18, flux.length)] - prefix[Math.max(i - 17, 0)]) / 35;
    flux[i] = Math.max(0, flux[i] - 1.25 * average);
  }
  return flux;
}

function maxBetween(a, start, end) {
  let peak = 0;
  end = Math.min(a.length, end);
  for (let i = Math.max(0, start); i < end; i++) peak = Math.max(peak, a[i]);
  return peak;
}

// A loud chorus shouldn't make a full-strength verse snare look like a
// ghost note. Change the classification reference only in quieter passages.
// Use overlapping windows and a floor so background noise stays quiet.
function localLevels(rms, fps, global) {
  const stride = Math.round(fps / 4);
  const levels = [];
  for (let i = 0; i < rms.length + stride; i += stride) {
    const window = rms.slice(Math.max(0, i - 3 * stride), i + 3 * stride).sort();
    const local = Math.max(window[Math.floor(window.length * 0.84)],
      0.39 * window[Math.floor(window.length * 0.985)]);
    levels.push(Math.min(global, Math.max(global * 0.12, local * 1.45)));
  }
  return i => {
    const k = Math.floor(i / stride), f = i / stride - k;
    return (1 - f) * levels[k] + f * levels[k + 1];
  };
}

// Compare each transient with its own lead-in. A sustained bass note under
// a cymbal, for example, should not turn that cymbal into a detected kick.
function transients(flux, bands, rms, globalLevel, fps, flatness, hop) {
  const events = [];
  const reference = localLevels(rms, fps, globalLevel);
  const threshold = Math.max(0.16, percentile(flux, 0.995) * 0.056);
  const strengths = new Float32Array(5);
  let prevPeak = -15;
  for (let i = 0; i < flux.length; i++) {
    if (flux[i] < threshold || flux[i] < maxBetween(flux, i - 5, i + 6)) continue;
    const loud = maxBetween(rms, i - 1, i + 9);
    if (loud < globalLevel * 0.024) continue;
    const level = reference(i);
    for (let band = 0; band < 5; band++) {
      const data = bands[band];
      // Measure one common 55 ms attack. A slightly earlier cymbal in the
      // same attack isn't the background noise floor of the later snare.
      const before = maxBetween(data, i - 13, i - 5);
      const peak = maxBetween(data, i - 5, i + (band ? 6 : 10));
      strengths[band] = Math.max(0, peak - before * 0.84);
    }
    const [low, body, mid, attack, air] = strengths;
    const sum = low + body + mid + attack + air + EPS;
    const presence = (attack + air) / sum;
    const bass = clamp((low / sum - 0.135) * 2.6);
    const kick = clamp((low / level) * 1.26) * bass;
    const hat = clamp(air / level * 6.3) * clamp(air / (attack + level * 0.014) * 1.52 - 0.16);
    // A kick and hat together can have plenty of bass and treble but lack
    // the midrange crack of a snare. Conversely a hat shouldn't mask a snare.
    const noise = Math.sqrt((attack + air * 0.26) * (body * 0.23 + mid * 0.77));
    const punch = clamp((mid + 0.22 * attack) * 2.25 / (body + 0.3 * low + 0.3 * air + EPS) - 0.28);
    const snare = Math.min(1, noise * 4.2 / level, (mid + body * 0.25) * 2.92 / level)
      * punch * clamp(presence * 12);
    // Backtrack to the start of the transient to align a supporting hit.
    let start = i;
    while (start > 0 && i - start < 3 && flux[start - 1] > flux[i] * 0.13) start--;
    const texture = (snare + hat > 0.03) ? clamp((flatness(start * hop) - 0.29) / 0.34) : 0;
    const event = {
      time: (start + 0.22) / fps, strength: Math.sqrt(flux[i]), kick,
      snare: snare * texture, hat: hat * texture
    };
    // Keep level (physical amplitude) separate from classification confidence.
    // Two confident kick detections can be very different in loudness.
    let power = 0;
    const end = Math.min(rms.length, start + 8);
    for (let j = start; j < end; j++) power += rms[j] ** 2;
    event.rms = Math.sqrt(power / (end - start));
    const lowTail = maxBetween(bands[0], start + 23, start + 33);
    const sustained = clamp(lowTail / (low + EPS));
    const edge = clamp((mid + attack) / (low + level * 0.12) * 3);
    event.bassNote = sustained * (1 - edge);
    if (event.snare > 0.08) {
      // Track the mid-band attack separately when a hi-hat lands first.
      const crack = bands[2];
      const peak = maxBetween(crack, i - 2, i + 6);
      let onset = Math.max(0, i - 2);
      while (onset < i + 5 && crack[onset] < peak * 0.35) onset++;
      event.snareTime = Math.max(0, Math.min((onset - 0.88) / fps, event.time + 0.024));
    }
    if (i - prevPeak < 10 && events.length) {
      // Collapse multiple peaks from the body and wire rattle of the same hit.
      const previous = events.at(-1);
      if (event.strength > previous.strength * 1.45) previous.time = event.time;
      if (event.kick > previous.kick) previous.bassNote = event.bassNote;
      if (event.snare > previous.snare && event.snareTime != null) previous.snareTime = event.snareTime;
      for (const key of ['strength', 'kick', 'snare', 'hat', 'rms']) {
        previous[key] = Math.max(previous[key], event[key]);
      }
    } else {
      events.push(event);
      prevPeak = i;
    }
  }
  return events;
}

function levels(rms, level, fps) {
  const energy = new Float32Array(Math.ceil(rms.length * 20 / fps));
  // Separate 50 ms bins. A centered smoothing window would leak an upcoming
  // loud downbeat into the quiet bar before it. Average at the point of use.
  for (let i = 0; i < energy.length; i++) {
    const from = Math.round(i * fps / 20);
    const to = Math.min(rms.length, Math.round((i + 1) * fps / 20));
    let power = 0;
    for (let j = from; j < to; j++) power += rms[j] ** 2;
    energy[i] = Math.sqrt(power / Math.max(1, to - from)) / level;
  }
  return energy;
}

export function analyze(x, sampleRate, progress = () => {}) {
  if (x.length < sampleRate * 2) throw new Error('Choose a track at least two seconds long.');
  const hop = Math.round(sampleRate / 200);
  const fps = sampleRate / hop;
  const duration = x.length / sampleRate;
  const rms = envelope(x, sampleRate, hop, 0, 1);
  const level = Math.max(percentile(rms, 0.84), percentile(rms, 0.985) * 0.39, maxBetween(rms, 0, rms.length) * 0.045);
  if (!Number.isFinite(level) || level < 0.00001) {
    throw new Error('This track is silent. Choose a file with audible music.');
  }
  const peaks = waveform(x);
  const bands = [[78, 0.84], [235, 0.85], [950, 0.65], [3560, 0.72], [8970, 0.72]]
    .map(([freq, q], i) => {
      progress(0.08 + i * 0.09);
      return envelope(x, sampleRate, hop, freq, q);
    });
  progress(0.59);
  const flux = novelty(bands, level);
  const events = transients(flux, bands, rms, level, fps, flatnessMeter(x, sampleRate), hop);
  const energy = levels(rms, level, fps);
  progress(0.72);
  let grid = estimateGrid(events, duration, p => progress(0.72 + 0.45 * (p - 0.72)));
  const pitched = events.filter(e => e.hat > 0.35 || e.kick * (1 - 0.7 * e.bassNote) > 0.45).length <
    Math.max(3, 0.14 * duration);
  // Keep the precise, fractional global clock for a clean, stable recording.
  // For ambiguous material, let independent bass and treble rhythms vote.
  if (duration >= 7) {
    const sub = envelope(x, sampleRate, hop, 60, 1.25);
    const shimmer = envelope(x, sampleRate, hop, Math.min(12800, sampleRate * 0.42), 2.38);
    progress(0.91);
    grid = tracePulse({ grid, sub, shimmer, events, bands, fps, level, duration, pitched,
      tonalFlux: () => spectralFlux(x, sampleRate, hop, level) });
  }
  progress(0.96);
  const harmony = analyzeHarmony(x, sampleRate, level);
  if (pitched && !grid.tonal && !grid.points && grid.confidence < 0.55) {
    grid = phraseClock(harmony, energy, duration) || grid;
  }
  progress(1);
  return { peaks, events, energy, level, harmony, grid, sampleRate, duration, length: x.length };
}
