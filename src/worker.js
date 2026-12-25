import { analyze } from './analysis.js';
import { applyEnvelope, encodeWav, headroom, prepareMix, renderDrums } from './render.js';
import { playbackHits, speedUp } from './resample.js';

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
        reply(result, [result.peaks.buffer, result.energy.buffer]);
        break;
      }
      case 'render': {
        const { speed, sourceSpeed, muted } = data;
        const song = current?.speed === speed ? current.song : speedUp(channels, speed);
        const hits = playbackHits(data.hits, speed);
        const drums = renderDrums(song[0].length, kit, hits, muted);
        const { peaks, envelope } = prepareMix(song, drums, rate);
        current = { peaks, envelope, hits, muted, speed, song };
        // Compare against the player, not the last worker job. A newer
        // edit can supersede a render before the player ever receives it.
        const audio = speed === sourceSpeed ? [] : song.map(x => x.slice());
        reply({ drums, peaks, speed, audio }, [drums.buffer, ...audio.map(x => x.buffer)]);
        break;
      }
      case 'export': {
        const drums = renderDrums(current.song[0].length, kit, current.hits, current.muted);
        applyEnvelope(drums, current.envelope);
        const gain = headroom(current.peaks, data.volume);
        const wav = encodeWav(current.song, drums, rate, data.volume, gain, data.drumsOnly);
        reply(wav, [wav]);
        break;
      }
      default: throw new Error('Unknown audio operation.');
    }
  } catch (err) {
    self.postMessage({ id, error: err.message || 'Unable to process this recording.' });
  }
};
