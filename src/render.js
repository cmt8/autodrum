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

// A short layer made from the same kit provides a beater transient on small
// speakers. Over a strong kick, omit the fundamental and use only this layer.
function prepareKit(kit) {
  const { kick, snare, hat } = kit;
  const attack = new Float32Array(Math.min(kick.length, 3969));
  for (let i = 0; i < attack.length; i++) {
    const knock = 0.65 * (kick[2 * i] || 0) + 0.35 * (kick[3 * i] || 0);
    const tick = (snare[i] || 0) * Math.exp(-i / 580);
    const fade = Math.min(1, (attack.length - 1 - i) / 720);
    attack[i] = fade * Math.tanh(1.75 * (knock + 1.65 * tick));
  }
  const body = kick.map((v, i) => Math.tanh(1.35 * v + 0.44 * (attack[i] || 0)));
  return {
    attack: normalizeAttack(attack),
    kick: normalizeAttack(body),
    snare: normalizeAttack(snare.map(v => Math.tanh(2.05 * v))),
    hat: normalizeAttack(hat.map(v => Math.tanh(1.6 * v)))
  };
}

export function renderDrums(length, kit, hits, muted = []) {
  const out = new Float32Array(length);
  const voices = prepareKit(kit);
  for (const { frame, instrument, gain, role } of hits) {
    if (muted.includes(instrument)) continue;
    const voice = voices[role === 'attack' ? 'attack' : instrument];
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

// A convex upper bound on the peak at any volume in [0, 1]. Using the same
// linear attenuation for all modes avoids clipping, pumping and A/B bias.
export function headroom({ original, combined }, volume) {
  const bound = original + (combined - original) * drumGain(volume);
  return CEILING / Math.max(CEILING, bound);
}

export function encodeWav(channels, drums, rate, volume, gain, drumsOnly) {
  const count = drumsOnly ? 1 : channels.length;
  const bytes = drums.length * count * 2;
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
  for (let i = 0; i < drums.length; i++) {
    const hit = drums[i] * amount;
    for (let ch = 0; ch < count; ch++) {
      const sample = gain * (drumsOnly ? hit : channels[ch][i] + hit);
      const pcm = Math.round(Math.min(1, Math.max(-1, sample)) * 32767);
      view.setInt16(offset, pcm, true);
      offset += 2;
    }
  }
  return file;
}
