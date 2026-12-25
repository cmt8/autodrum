import { DEFAULT_MIX } from './groove.js';

// 75% is the calibrated level. The top quarter adds up to 5 dB of drive.
export const drumGain = volume => volume * volume;

function normalizeAttack(voice) {
  const attack = Math.min(1764, voice.length); // 40 ms at the engine's 44.1 kHz
  let sum = 0;
  for (let i = 0; i < attack; i++) sum += voice[i] ** 2;
  const rms = Math.max(1e-6, Math.sqrt(sum / Math.max(1, attack)));
  const scale = 1 / (rms * drumGain(DEFAULT_MIX.volume));
  return voice.map(value => value * scale);
}

// Pitched slices of the kit for rapid fills. The envelope closes before
// the cut to keep retriggered notes free of clicks.
function sliceVoice(source, pitch, milliseconds, drive, hold = 1) {
  const size = Math.round(milliseconds * 44.1);
  const data = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const position = (i - i % hold) * pitch;
    const j = Math.floor(position), t = position - j;
    const value = (source[j] || 0) * (1 - t) + (source[j + 1] || 0) * t;
    const edge = Math.min(1, (size - 1 - i) / 380);
    data[i] = Math.tanh(drive * value) * edge;
  }
  return data;
}

// A short, bright rim tone gives the cross rhythm a separate register.
function percussion(hat, frequency, decay, bend) {
  const data = new Float32Array(Math.round(decay * 6 * 44100));
  for (let i = 0; i < data.length; i++) {
    const t = i / 44100;
    const phase = 2 * Math.PI * frequency * t + bend * (1 - Math.exp(-230 * t));
    const tone = Math.sin(phase) + 0.42 * Math.sin(1.64 * phase) + 0.17 * Math.sin(2.77 * phase);
    const transient = 1.7 * (hat[i] || 0) * Math.exp(-190 * t);
    data[i] = Math.min(1, i / 15, (data.length - 1 - i) / 80) *
      Math.tanh(0.82 * tone + transient) * Math.exp(-t / decay);
  }
  return normalizeAttack(data);
}

const cache = new WeakMap();

// A short layer made from the same kit provides a beater transient on small
// speakers. Over a strong kick, omit the fundamental and use only this layer.
function prepareKit(kit) {
  if (cache.has(kit)) return cache.get(kit);
  const { kick, snare, hat } = kit;
  const attack = new Float32Array(Math.min(kick.length, 3969));
  for (let i = 0; i < attack.length; i++) {
    const knock = 0.65 * (kick[2 * i] || 0) + 0.35 * (kick[3 * i] || 0);
    const tick = (snare[i] || 0) * Math.exp(-i / 580);
    const fade = Math.min(1, (attack.length - 1 - i) / 720);
    attack[i] = fade * Math.tanh(1.75 * (knock + 1.65 * tick));
  }
  const body = kick.map((v, i) => Math.tanh(1.35 * v + 0.44 * (attack[i] || 0)));
  const snap = sliceVoice(snare, 1.18, 157, 2.85);
  for (let i = 0; i < snap.length; i++) {
    const crack = (hat[i] || 0) * Math.exp(-i / 740);
    const body = (snare[i - 525] || 0) + 0.48 * (snare[i - 970] || 0);
    snap[i] = Math.tanh(snap[i] + 0.8 * crack + 0.65 * body) * Math.min(1, (snap.length - 1 - i) / 600);
  }
  const drive = body.map((v, i) => {
    const t = i / 44100;
    const bass = Math.sin(2 * Math.PI * (51 * t + 1.3 * (1 - Math.exp(-t * 62))));
    return Math.tanh(v * 2.25 + 0.68 * bass * Math.exp(-18 * t)) * Math.min(1, (body.length - 1 - i) / 780);
  });
  const voices = {
    attack: normalizeAttack(attack),
    kick: normalizeAttack(body),
    snare: normalizeAttack(snare.map(v => Math.tanh(2.05 * v))),
    hat: normalizeAttack(hat.map(v => Math.tanh(1.6 * v))),
    snap: normalizeAttack(snap),
    drive: normalizeAttack(drive),
    click: normalizeAttack(sliceVoice(attack, 1.1, 64, 2.6)),
    clap: normalizeAttack(sliceVoice(snap, 0.87, 97, 1.63)),
    chip: normalizeAttack(sliceVoice(snare, 1.56, 46, 3.2)),
    crush: normalizeAttack(sliceVoice(snare, 0.76, 52, 3.7, 4)),
    hiss: normalizeAttack(sliceVoice(hat, 1.08, 56, 1.8)),
    open: normalizeAttack(sliceVoice(hat, 0.83, 130, 1.8)),
    tick: normalizeAttack(sliceVoice(hat, 1.52, 32, 2.4)),
    bell: percussion(hat, 817, 0.041, 2.8),
    rim: percussion(hat, 1130, 0.024, 1.6),
    zap: percussion(hat, 700, 0.033, 36)
  };
  cache.set(kit, voices);
  return voices;
}

export function renderDrums(length, kit, hits, muted = []) {
  const out = new Float32Array(length);
  const voices = prepareKit(kit);
  for (const { frame, instrument, gain, role, voice: variant } of hits) {
    if (muted.includes(instrument)) continue;
    const voice = voices[variant || (role === 'attack' ? 'attack' : instrument)];
    const size = Math.min(voice.length, length - frame);
    for (let i = 0; i < size; i++) out[frame + i] += gain * voice[i];
  }
  const fade = Math.min(length, 256);
  for (let i = 0; i < fade; i++) out[length - 1 - i] *= i / fade;
  return out;
}

const BLOCK = 96;
const CEILING = 0.978;

// Track the larger of the drum stem and both stereo sums at full volume.
// The input remains untouched. Only the added layer has a gain envelope.
function scan(channels, drums, blocks) {
  const left = channels[0], right = channels[1] || left;
  let original = 0, combined = 0, stem = 0;
  for (let i = 0, b = 0; i < drums.length; b++) {
    const end = Math.min(drums.length, i + BLOCK);
    let peak = 0, drum = 0;
    for (; i < end; i++) {
      const d = drums[i], l = left[i], r = right[i];
      original = Math.max(original, Math.abs(l), Math.abs(r));
      drum = Math.max(drum, Math.abs(d));
      peak = Math.max(peak, Math.abs(l + d), Math.abs(r + d));
    }
    peak = Math.max(peak, drum);
    if (blocks) {
      blocks.sum[b] = peak;
      blocks.stem[b] = drum;
    }
    combined = Math.max(combined, peak);
    stem = Math.max(stem, drum);
  }
  return { original, combined: Math.max(original, combined), stem };
}

export function measurePeaks(channels, drums) {
  return scan(channels, drums);
}

export function applyEnvelope(drums, envelope) {
  if (!envelope) return;
  for (let b = 0; b < envelope.length - 1; b++) {
    const from = envelope[b], to = envelope[b + 1];
    if (from === 1 && to === 1) continue;
    const start = b * BLOCK, end = Math.min(start + BLOCK, drums.length);
    for (let i = start; i < end; i++) drums[i] *= from + (to - from) * ((i - start) / BLOCK);
  }
}

// An isolated crest should not lower the entire recording. Find a ceiling
// from the louder drum-active windows, excluding rests and sample tails.
// At each peak solve for the largest safe drum multiplier. Both adjacent
// knots must obey it, so linear interpolation cannot exceed the bound.
export function prepareMix(channels, drums, rate) {
  const count = Math.ceil(drums.length / BLOCK);
  const blocks = { sum: new Float32Array(count), stem: new Float32Array(count) };
  const raw = scan(channels, drums, blocks);
  if (raw.combined <= CEILING || !raw.stem) return { peaks: raw };
  const sounding = blocks.stem.filter(x => x > 0).sort();
  // An outlier must not classify the entire rest of the part as silence.
  const floor = Math.min(0.015 * raw.stem, 0.10 * sounding[Math.floor(sounding.length * 0.9)]);
  const active = blocks.sum.filter((_, i) => blocks.stem[i] > floor).sort();
  const limit = Math.max(CEILING, raw.original + 0.02 * raw.stem, active[Math.floor(active.length * 0.97)]);
  if (limit >= raw.combined) return { peaks: raw };
  const left = channels[0], right = channels[1] || left;
  const envelope = new Float32Array(count + 1).fill(1);
  for (let b = 0; b < count; b++) {
    if (blocks.sum[b] <= limit) continue;
    const end = Math.min(drums.length, (b + 1) * BLOCK);
    let gain = 1;
    for (let i = b * BLOCK; i < end; i++) {
      const d = drums[i];
      if (!d) continue;
      const s = d > 0 ? Math.max(0, left[i], right[i]) : Math.max(0, -left[i], -right[i]);
      gain = Math.min(gain, (limit - s) / Math.abs(d));
    }
    envelope[b] = Math.min(envelope[b], gain);
    envelope[b + 1] = gain;
  }
  // Linked 1.5 ms lookahead and 9 ms recovery, with no delay to either track.
  const attack = Math.exp(-BLOCK / (rate * 0.0015));
  const release = Math.exp(-BLOCK / (rate * 0.009));
  for (let i = 1; i <= count; i++) {
    envelope[i] = Math.min(envelope[i], 1 - release * (1 - envelope[i - 1]));
  }
  for (let i = count - 1; i >= 0; i--) {
    envelope[i] = Math.min(envelope[i], 1 - attack * (1 - envelope[i + 1]));
  }
  applyEnvelope(drums, envelope);
  return { peaks: scan(channels, drums), envelope };
}

// Check all four corners of the two independent live faders. Include the
// unedited song and each solo stem so A/B stays level and never clips.
export function remixPeaks(peaks, dry, bed, drums, bass) {
  if (!bass) return peaks;
  let original = peaks.original, low = 0, full = peaks.stem;
  for (let ch = 0; ch < bed.length; ch++) {
    const raw = dry[ch], edited = bed[ch];
    for (let i = 0; i < bass.length; i++) {
      original = Math.max(original, Math.abs(raw[i]));
      const value = edited[i] + bass[i];
      low = Math.max(low, Math.abs(bass[i]), Math.abs(value));
      full = Math.max(full, Math.abs(value + drums[i]));
    }
  }
  return { ...peaks, original, combined: Math.max(original, peaks.combined),
    low: Math.max(original, low), full: Math.max(original, low, full) };
}

// Interpolating peak bounds is safe for every mixture of the corners.
export function headroom({ original, combined, low, full }, volume, bassLevel = 0) {
  const drums = drumGain(volume);
  let bound = original + (combined - original) * drums;
  if (low != null) bound += (low + (full - low) * drums - bound) * bassLevel;
  return CEILING / Math.max(CEILING, bound);
}

export function encodeWav(channels, drums, rate, volume, gain, part = 'mix', bass = null, bassLevel = 0) {
  const drumsOnly = part === true || part === 'drums';
  const count = drumsOnly || part === 'bass' ? 1 : channels.length;
  const length = channels[0].length;
  const bytes = length * count * 2;
  if (bytes + 44 > 0xffffffff) throw new Error('This audio is too long for a WAV file.');
  const file = new ArrayBuffer(44 + bytes);
  const view = new DataView(file);
  const word = (offset, value) => view.setUint16(offset, value, true);
  const dword = (offset, value) => view.setUint32(offset, value, true);
  const tag = (offset, name) => {
    for (let i = 0; i < name.length; i++) view.setUint8(offset + i, name.charCodeAt(i));
  };
  tag(0, 'RIFF');
  dword(4, bytes + 36);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  dword(16, 16);
  word(20, 1);
  word(22, count);
  dword(24, rate);
  dword(28, rate * count * 2);
  word(32, count * 2);
  word(34, 16);
  tag(36, 'data');
  dword(40, bytes);
  const amount = drumGain(volume);
  let offset = 44;
  for (let i = 0; i < length; i++) {
    const hit = drums ? drums[i] * amount : 0;
    const note = bass ? bass[i] * bassLevel : 0;
    for (let ch = 0; ch < count; ch++) {
      const sample = gain * (drumsOnly ? hit : part === 'bass' ? note :
        part === 'bed' ? channels[ch][i] : channels[ch][i] + hit + note);
      const pcm = Math.round(Math.min(1, Math.max(-1, sample)) * 32767);
      view.setInt16(offset, pcm, true);
      offset += 2;
    }
  }
  return file;
}
