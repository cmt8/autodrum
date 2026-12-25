import { analyze } from './analysis.js';
import { applyEnvelope, encodeWav, headroom, prepareMix, renderDrums } from './render.js';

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
        const drums = renderDrums(channels[0].length, kit, data.hits, data.muted);
        const { peaks, envelope } = prepareMix(channels, drums, rate);
        current = { peaks, envelope, hits: data.hits, muted: data.muted };
        reply({ drums, peaks }, [drums.buffer]);
        break;
      }
      case 'export': {
        const drums = renderDrums(channels[0].length, kit, current.hits, current.muted);
        applyEnvelope(drums, current.envelope);
        const gain = headroom(current.peaks, data.volume);
        const wav = encodeWav(channels, drums, rate, data.volume, gain, data.drumsOnly);
        reply(wav, [wav]);
        break;
      }
      default: throw new Error('Unknown audio operation.');
    }
  } catch (err) {
    self.postMessage({ id, error: err.message || 'Unable to process this recording.' });
  }
};
