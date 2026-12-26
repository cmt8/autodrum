const mod = (x, n) => ((x % n) + n) % n;
const clamp = x => Math.min(1, Math.max(0, x));

const FPS = 200;
const MIN_BPM = 60;
const MAX_BPM = 200;
const BINS = 64; // phase resolution per quarter note

// Recurrence at one, two and four beats helps when alternating beats
// have different timbres, as with a kick followed by a snare.
function candidates(events, duration) {
  const signal = new Float32Array(Math.ceil(duration * FPS) + 1);
  for (const e of events) {
    const mid = Math.round(e.time * FPS);
    for (let i = Math.max(0, mid - 6); i <= Math.min(mid + 6, signal.length - 1); i++) {
      signal[i] += Math.exp(-0.095 * (i - mid) ** 2) * e.strength;
    }
  }
  const first = Math.floor(FPS * 60 / MAX_BPM), last = Math.ceil(FPS * 60 / MIN_BPM);
  const corr = new Float32Array(last * 4 + 2);
  let norm = 0;
  for (let i = 0; i < signal.length; i++) norm += signal[i] ** 2;
  for (let lag = first >> 1; lag < corr.length; lag++) {
    let dot = 0;
    for (let k = lag; k < signal.length; k++) dot += signal[k] * signal[k - lag];
    corr[lag] = dot / (norm + 1e-9);
  }
  const top = [];
  for (let lag = first; lag <= last; lag++) {
    const weight = (corr[lag] + 0.7 * corr[2 * lag] + 0.32 * corr[3 * lag] +
      0.38 * corr[4 * lag] + 0.18 * corr[Math.round(lag / 2)]) / 2.58;
    top.push({ bpm: 60 * FPS / lag, weight });
  }
  const unique = [];
  for (const option of top.sort((a, b) => b.weight - a.weight)) {
    if (unique.every(o => Math.abs(o.bpm / option.bpm - 1) > 0.035)) unique.push(option);
    if (unique.length === 7) break;
  }
  return unique;
}

// Fold the whole song into one beat. Search fine subdivisions of each
// autocorrelation candidate so fractional tempos don't drift at the end.
function coherence(events, bpm, bins) {
  bins.fill(0);
  const rate = BINS * bpm / 60;
  for (const e of events) {
    const bin = Math.round(e.time * rate) % BINS;
    bins[bin] += e.strength * (1 + 0.45 * e.kick + 0.5 * e.snare);
  }
  let best = 0;
  const half = BINS / 2;
  const mask = BINS - 1;
  const width = Math.round(BINS * bpm / 60 * 0.04);
  for (let i = 0; i < BINS; i++) {
    let value = 0;
    for (let j = -width; j <= width; j++) {
      const w = 1 - Math.abs(j) / (width + 1);
      value += w * (bins[(i + j) & mask] + 0.62 * bins[(i + j + half) & mask]);
    }
    best = Math.max(best, value);
  }
  return best;
}

function findTempo(events, duration) {
  const options = candidates(events, duration);
  const norm = events.reduce((sum, e) => sum + e.strength * (1 + 0.45 * e.kick + 0.5 * e.snare), 0);
  let winner = { score: -1 };
  const bins = new Float64Array(BINS);
  const step = Math.max(0.004, Math.min(0.16, 2.3 / duration));
  for (const { bpm, weight } of options) {
    let best = 0, tempo = bpm;
    const span = Math.min(3.3, bpm * 0.015);
    for (let value = bpm - span; value <= bpm + span; value += step) {
      if (value < MIN_BPM || value > MAX_BPM) continue;
      const score = coherence(events, value, bins);
      if (score > best) { best = score; tempo = value; }
    }
    // Prefer an exact whole BPM where it explains the transients just as well.
    const integer = Math.round(tempo);
    if (coherence(events, integer, bins) >= best * 0.965) tempo = integer;
    const fit = best / Math.max(norm, 1e-6);
    const prior = Math.exp(-1.65 * Math.log(tempo / 111) ** 2);
    const { backbeat, halfTime, subdivisions, pulseFit, ternary, triple } = bestPhase(events, tempo);
    // A consistent snare on three with intervening eighths is evidence for a
    // half-time groove. Without the intervening notes, prefer the slower pulse.
    const feel = triple ? 0.18 : 0.16 * backbeat + (halfTime ? 0.16 * subdivisions : 0);
    const score = (0.62 * weight + 0.38 * fit) *
      (0.73 + 0.27 * prior + feel + 0.33 * ternary) * (0.73 + 0.27 * pulseFit);
    if (score > winner.score) winner = { bpm: Math.round(tempo * 1000) / 1000, score, fit };
  }
  return winner;
}

// Only change the bar length if kick and snare independently repeat every
// three beats at different positions. Three subdivisions alone mean swing.
export function tripleCycle(kicks, snares, bars) {
  if (bars < 5) return null;
  const dominant = values => {
    const [high, next] = [...values].sort((a, b) => b - a);
    return high > Math.max(0.53 * bars, 1.8 * next) ? values.indexOf(high) : -1;
  };
  const phase = dominant(kicks), backbeat = dominant(snares);
  if (phase < 0 || backbeat < 0 || phase === backbeat) return null;
  return { phase, backbeat: mod(backbeat - phase, 3) };
}

// Align the most plausible beat one. Bass attacks favor the one and three,
// backbeats favor two and four. Offbeats are credited at a lower weight.
export function bestPhase(events, bpm) {
  const beat = 60 / bpm;
  const size = BINS * 4;
  const pulse = new Float64Array(size);
  const bass = new Float64Array(size);
  const snap = new Float64Array(size);
  const width = Math.ceil(BINS * 0.065 / beat);
  for (const e of events) {
    const center = Math.round(e.time / beat * BINS);
    for (let i = -width; i <= width; i++) {
      const k = mod(center + i, size);
      const weight = Math.exp(-3.4 * (i / width) ** 2);
      pulse[k] += weight * e.strength;
      bass[k] += weight * e.kick;
      snap[k] += weight * e.snare;
    }
  }
  let best = -1, phase = 0;
  const scores = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    let score = 0;
    for (let j = 0; j < 4; j++) {
      const k = (i + BINS * j) % size;
      const off = (k + BINS / 2) % size;
      score += pulse[k] + 0.52 * pulse[off];
      score += bass[k] * [5.6, 0.35, 3.4, 0.35][j] + 0.37 * bass[off];
      score += snap[k] * [-0.5, 3.6, 0.38, 3.6][j] + 0.35 * snap[off];
    }
    scores[i] = score;
    if (score > best) { best = score; phase = i; }
  }
  // A repeating two-beat figure admits two equivalent bar starts. Prefer the
  // one near the first audible accent instead of letting frame jitter decide.
  const alternate = (phase + 2 * BINS) % size;
  const first = events[0].time;
  const initialKick = events.find(e => e.kick > 0.56 && e.bassNote < 0.65);
  const reference = initialKick && initialKick.time - first < beat * 8 ? initialKick.time : first;
  const distance = slot => Math.abs(mod(slot * beat / BINS - reference + 2 * beat, 4 * beat) - 2 * beat);
  if (scores[alternate] > best * 0.97 && distance(alternate) < distance(phase)) phase = alternate;
  let anchor = (phase >= size - BINS * 0.12 ? phase - size : phase) * beat / BINS;
  const byBeat = [0, 0, 0, 0];
  const kicks = [0, 0, 0], snares = [0, 0, 0];
  let aligned = 0, total = 0, offbeats = 0;
  let drums = 0, onPulse = 0, thirds = 0;
  for (const e of events) {
    const position = (e.time - anchor) / beat;
    const near = Math.round(position);
    const delta = Math.abs(position - near) * beat;
    // A syncopated hat or triplet roll may dominate the full-band onset
    // curve. Look for the rate that puts real drum accents on the pulse.
    const kick = e.kick * (1 - 0.7 * (e.bassNote || 0));
    const drum = Math.max(kick, e.snare) ** 2;
    drums += drum;
    if (delta < Math.min(0.053, 0.15 * beat)) {
      onPulse += drum;
      kicks[mod(near, 3)] += kick ** 2;
      snares[mod(near, 3)] += e.snare ** 2;
    }
    if (Math.abs(delta / beat - 1 / 3) < 0.048) thirds += e.strength;
    if (delta < 0.065) byBeat[mod(near, 4)] += e.snare ** 2;
    if (beat * 0.5 - delta < 0.044) offbeats += e.strength;
    if (Math.min(delta, beat * 0.5 - delta) < 0.044) aligned += e.strength;
    total += e.strength;
  }
  if (Math.abs(anchor) < 0.009) anchor = 0;
  const measures = (events.at(-1).time - first) / (4 * beat);
  const triple = tripleCycle(kicks, snares, measures * 4 / 3);
  const halfTime = byBeat[2] > Math.max(1.3, measures * 0.31, 1.6 * (byBeat[1] + byBeat[3]), 1.45 * byBeat[0]);
  const subdivisions = clamp(offbeats / Math.max(total * 0.25, 1e-5));
  const even = byBeat[0] + byBeat[2], odd = byBeat[1] + byBeat[3];
  const backbeat = clamp((odd - even) / Math.max(2, odd + even));
  const pulseFit = (onPulse + 1) / (drums + 1);
  const ternary = clamp((thirds - offbeats) / (0.37 * total + 1e-5)) * backbeat;
  return { anchor, halfTime, subdivisions, backbeat, pulseFit, ternary, triple,
    aligned: aligned / Math.max(total, 1e-5) };
}

export function estimateGrid(events, duration, progress = () => {}) {
  if (events.length < 4) {
    return { bpm: 120, anchor: events[0]?.time ?? 0, halfTime: false, confidence: 0 };
  }
  const { bpm, score } = findTempo(events, duration);
  progress(0.93);
  const { anchor, aligned, halfTime, triple } = bestPhase(events, bpm);
  const confidence = clamp((score * 0.66 + aligned * 0.34 - 0.2) / 0.48) * clamp(events.length / 12);
  if (triple) {
    const beat = 60 / bpm;
    return { bpm, anchor: mod(anchor + triple.phase * beat, 3 * beat),
      halfTime: false, beatsPerBar: 3, backbeat: triple.backbeat, confidence };
  }
  return { bpm, anchor, halfTime, confidence };
}
