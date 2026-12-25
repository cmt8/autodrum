import { analyze } from './analysis.js';
import { applyEnvelope, encodeWav, headroom, prepareMix, remixPeaks, renderDrums } from './render.js';
import { playbackHits, speedUp } from './resample.js';
import { renderLoop } from './loop-audio.js';

let channels, rate, kit, current;

function downmix(input) {
  if (input.length === 1) return input[0];
  const [left, right] = input;
  const mono = new Float32Array(left.length);
  let l = 0, r = 0, sum = 0;
  for (let i = 0; i < mono.length; i++) {
    mono[i] = (left[i] + right[i]) * 0.5;
    sum += mono[i] * mono[i];
    l += left[i] * left[i];
    r += right[i] * right[i];
  }
  // Avoid losing the pulse on phase-inverted stereo material.
  return sum > 0.04 * (l + r) ? mono : l > r ? left : right;
}

self.onmessage = ({ data }) => {
  const { id, type } = data;
  const reply = (result, transfers = []) => self.postMessage({ id, result }, transfers);
  try {
    switch (type) {
      case 'analyze': {
        ({ channels, rate, kit } = data);
        const result = analyze(downmix(channels), rate, progress => self.postMessage({ id, progress }));
        reply(result, [result.peaks.buffer, result.energy.buffer,
          result.harmony.pitch.buffer, result.harmony.strength.buffer]);
        break;
      }
      case 'render': {
        const { speed, sourceSpeed, muted, loop } = data;
        const song = current?.speed === speed ? current.song : speedUp(channels, speed);
        const hits = playbackHits(data.hits, speed);
        const drums = renderDrums(song[0].length, kit, hits, muted);
        const { bed, bass } = renderLoop(song, rate, speed, loop, hits, muted);
        const prepared = prepareMix(bed, drums, rate);
        const peaks = remixPeaks(prepared.peaks, song, bed, drums, bass);
        current = { peaks, envelope: prepared.envelope, hits, muted, speed, song, loop };
        // Compare against the player, not the last worker job. A newer
        // edit can supersede a render before the player ever receives it.
        const audio = speed === sourceSpeed ? [] : song.map(x => x.slice());
        const edited = bed === song ? [] : bed;
        const transfers = [drums, ...audio, ...edited];
        if (bass) transfers.push(bass);
        reply({ drums, peaks, speed, audio, edited, bass }, transfers.map(x => x.buffer));
        break;
      }
      case 'export': {
        const { song, hits, muted, speed, loop, envelope, peaks } = current;
        const { volume, bassLevel, part } = data;
        const drums = part === 'drums' || part === 'mix' ? renderDrums(song[0].length, kit, hits, muted) : null;
        if (drums) applyEnvelope(drums, envelope);
        const { bed, bass } = part === 'drums' ? { bed: song, bass: null } :
          renderLoop(song, rate, speed, loop, hits, muted, part !== 'bass');
        const gain = headroom(peaks, volume, bassLevel);
        const wav = encodeWav(bed, drums, rate, volume, gain, part, bass, bassLevel);
        reply(wav, [wav]);
        break;
      }
      default: throw new Error('Unknown audio operation.');
    }
  } catch (err) {
    self.postMessage({ id, error: err.message || 'Unable to process this recording.' });
  }
};
