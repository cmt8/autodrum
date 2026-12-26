// When individual attacks have no consistent pulse, look for a longer
// period in *sustained* changes of the lower register. Keep this separate
// from the transient tracker, which is much more precise on rhythmic audio.
const distance = (a, b) => Math.abs(((a - b + 30) % 12) - 6);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function changes({ pitch, strength, fps }, energy) {
  const start = energy.findIndex(x => x > 0.065);
  if (start < 0) return [];
  const markers = [{ time: start / 20, weight: 0.8 }];
  let first = 0;
  for (let i = 1; i <= pitch.length; i++) {
    if (i < pitch.length && distance(pitch[i], pitch[i - 1]) < 0.9) continue;
    if (first / fps > start / 20 && i - first >= 0.25 * fps) {
      let peak = 0;
      for (let j = first; j < Math.min(i, first + 0.4 * fps); j++) peak = Math.max(peak, strength[j]);
      const sustain = Math.min(1, (i - first) / (fps * 1.5));
      if (peak >= 0.14) markers.push({ time: first / fps,
        weight: (0.42 + 0.58 * sustain) * (0.45 + 0.55 * Math.min(1, peak / 0.6)) });
    }
    first = i;
  }
  return markers;
}

// A single harmony change can identify the start or midpoint of a bar,
// never several independent beats. Favor a run of regularly spaced changes
// over a faster clock that happens to contain all of them.
function fit(markers) {
  const span = markers.at(-1).time - markers[0].time;
  const bins = 64;
  const sums = new Float64Array(bins);
  const kernel = new Float64Array(bins);
  let best = null;
  for (let bar = 1.28; bar <= 4.01; bar += Math.max(0.001, 0.08 * bar / span)) {
    const width = Math.min(0.18 / bar, 0.067);
    for (let j = 0; j < bins; j++) {
      const d = Math.min(j, bins - j) / bins;
      kernel[j] = Math.exp(-0.5 * (d / width) ** 2) + 0.23 * Math.exp(-0.5 * ((0.5 - d) / width) ** 2);
    }
    sums.fill(0);
    for (const m of markers) sums[Math.round(m.time / bar * bins) % bins] += m.weight;
    for (let i = 0; i < bins; i++) {
      let weight = 0;
      for (let j = 0; j < bins; j++) weight += sums[j] * kernel[(i - j + bins) % bins];
      const score = weight * Math.sqrt(bar / span);
      if (!best || score > best.score) best = { bar, phase: bar * i / bins, score };
    }
  }
  return best;
}

export function phraseClock(harmony, energy, duration) {
  const markers = changes(harmony, energy);
  if (markers.length < 6 || markers.at(-1).time - markers[0].time < 9) return null;
  const { bar, phase } = fit(markers);
  const anchors = new Map();
  for (const mark of markers) {
    const k = Math.round((mark.time - phase) / bar);
    const residual = mark.time - (phase + k * bar);
    if (Math.abs(residual) > Math.min(0.28, bar * 0.105)) continue;
    if (!anchors.has(k) || anchors.get(k).weight < mark.weight) anchors.set(k, mark);
  }
  if (anchors.size < 6) return null;
  const keys = [...anchors.keys()];
  const coverage = anchors.size / (keys.at(-1) - keys[0] + 1);
  const support = [...anchors.values()].reduce((s, m) => s + m.weight, 0) /
    markers.reduce((s, m) => s + m.weight, 0);
  if (coverage < 2 / 3 || support < 0.44) return null;

  // A pitch change can lag a soft attack. Pull the clock toward the
  // entrance by at most 120 ms so the very first note cannot set the
  // timing of an otherwise consistent passage by itself.
  const first = markers[0].time;
  const entrance = phase + Math.round((first - phase) / bar) * bar;
  const offset = first - entrance;
  const origin = Math.abs(offset) < Math.min(0.24, bar * 0.08) ?
    entrance + clamp(offset, -0.12, 0.12) : phase;
  let sum = 0, total = 0;
  for (const [k, m] of anchors) {
    const n = Math.round((phase + k * bar - origin) / bar);
    sum += n * (m.time - origin) * m.weight;
    total += n * n * m.weight;
  }
  const period = clamp(sum / total, Math.max(1.2, bar * 0.988), Math.min(4, bar * 1.012));
  const beat = period / 4;
  const anchor = origin + Math.round((phase + keys[0] * bar - origin) / bar) * period;
  // Searching many tempos can make unrelated chord changes look regular.
  // Check the final clock with tighter tolerances. Short excerpts need a
  // particularly clear run before we infer any beats between their notes.
  const t = k => anchor + (k - keys[0]) * period;
  let locked = 0;
  for (const [k, m] of anchors) {
    if (Math.abs(m.time - t(k)) <= Math.min(0.16, period * 0.047)) locked++;
  }
  if (locked < Math.min(8, markers.length) || locked < markers.length * 0.46) return null;
  const spans = [];
  let start = keys[0], last = start;
  for (const key of [...keys.slice(1), Infinity]) {
    if (key - last > 3) {
      if (last - start >= 3) {
        spans.push([t(start) - 0.04, Math.min(duration, t(last) + period - 0.04)]);
      }
      start = key;
    }
    last = key;
  }
  if (!spans.length) return null;
  return { bpm: 60 / beat, anchor, beatsPerBar: 4, halfTime: false, triplets: false,
    tonal: true, phrased: true, confidence: Math.min(0.65, coverage * support), spans };
}
