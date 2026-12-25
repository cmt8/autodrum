import { readFileSync } from 'node:fs';

export const rate = 44100;
export const kit = {};
for (const name of ['hat', 'kick', 'snare']) {
  const file = readFileSync(new URL('../docs/assets/' + name + '.wav', import.meta.url));
  if (file.readUInt32LE(24) !== rate || file.readUInt16LE(22) !== 1 || file.readUInt16LE(34) !== 16) {
    throw new Error('Expected mono PCM16 test samples at 44.1 kHz');
  }
  kit[name] = Float32Array.from(
    new Int16Array(file.buffer, file.byteOffset + 44, (file.length - 44) / 2),
    sample => sample / 32768
  );
}

export function strike(pcm, name, time, gain) {
  const start = Math.round(time * rate), voice = kit[name];
  for (let i = 0; i < voice.length && i + start < pcm.length; i++) pcm[start + i] += gain * voice[i];
}

// A measured click-track fixture with accented and missing beats.
export function pulseTrain({ bpm = 120, bars = 8, offset = 0, half = false, hats = true,
  snare = () => 0.71, snareDelay = 0, syncopated = false, kick = true } = {}) {
  const beat = 60 / bpm;
  const pcm = new Float32Array(Math.round((offset + bars * 4 * beat) * rate));
  for (let i = 0; i < bars * 4; i++) {
    const time = offset + beat * i;
    if (kick && (i % 4 === 0 || (!half && i % 4 === 2))) strike(pcm, 'kick', time, 0.72);
    if (half ? i % 4 === 2 : i % 2 === 1) strike(pcm, 'snare', time + snareDelay, snare(i));
    if (hats) {
      strike(pcm, 'hat', time, 0.21);
      strike(pcm, 'hat', time + beat / 2, 0.31);
    }
    if (syncopated && i % 4 === 1) strike(pcm, 'kick', time + beat * 0.75, 0.4);
  }
  return pcm;
}
