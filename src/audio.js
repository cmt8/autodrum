import { DRUMS } from './groove.js';
import { drumGain, headroom } from './render.js';

export const RATE = 44100;
export const DEMOS = {
  funk: { file: 'after-hours.flac', name: 'After Hours' },
  dense: { file: 'rush-hour.mp3', name: 'Rush Hour' }
};

function createWorker() {
  const inline = document.getElementById('processing-worker');
  if (!inline) return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const url = URL.createObjectURL(new Blob([inline.textContent], { type: 'text/javascript' }));
  const worker = new Worker(url);
  URL.revokeObjectURL(url);
  return worker;
}

async function getFile(name) {
  const embedded = document.getElementById('sound-' + name);
  if (embedded) {
    const raw = atob(embedded.textContent);
    const output = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
    return output.buffer;
  }
  const response = await fetch(new URL('../assets/' + name, import.meta.url));
  if (!response.ok) throw new Error('Could not load the bundled audio. Please reload the page.');
  return response.arrayBuffer();
}

let kit;
function loadKit(decoder) {
  if (!kit) kit = Promise.all(DRUMS.map(async name => {
    const buffer = await decoder.decodeAudioData(await getFile(name + '.wav'));
    return [name, buffer.getChannelData(0).slice()];
  })).then(Object.fromEntries).catch(e => { kit = null; throw e; });
  return kit;
}

export async function decode(file, demo) {
  const decoder = new OfflineAudioContext(2, 1, RATE);
  const content = file ? await file.arrayBuffer() : await getFile(demo.file);
  let buffer;
  try { buffer = await decoder.decodeAudioData(content); }
  catch {
    throw new Error('Could not decode that audio. Try an unprotected WAV, MP3 or FLAC file.');
  }
  if (buffer.numberOfChannels > 2) throw new Error('Choose a mono or stereo recording.');
  if (buffer.duration < 2) throw new Error('Choose a track at least two seconds long.');
  return { buffer, samples: await loadKit(decoder) };
}

export class Session {
  constructor() {
    this.pending = new Map();
    this.sequence = 0;
    this.worker = createWorker();
    this.worker.onmessage = ({ data }) => {
      const { id, result, error, progress } = data;
      const task = this.pending.get(id);
      if (!task) return;
      if (progress != null) return task.progress?.(progress);
      this.pending.delete(id);
      if (error) task.reject(new Error(error));
      else task.resolve(result);
    };
    this.worker.onerror = () => this.close(new Error('Audio processing stopped. Try a shorter recording.'));
  }

  request(type, params, transfer = [], progress) {
    return new Promise((resolve, reject) => {
      if (!this.worker) return reject(new Error('Please reload the recording.'));
      const id = ++this.sequence;
      this.pending.set(id, { resolve, reject, progress });
      this.worker.postMessage({ type, id, ...params }, transfer);
    });
  }

  analyze(buffer, samples, progress) {
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i).slice());
    return this.request('analyze', { channels, rate: RATE, kit: samples }, channels.map(c => c.buffer), progress);
  }

  render(pattern, muted, sourceSpeed = 1) {
    return this.request('render', {
      hits: pattern.hits, loop: pattern.loop, muted: [...muted], speed: pattern.map.speed, sourceSpeed
    });
  }

  close(reason = new DOMException('Cancelled', 'AbortError')) {
    this.worker?.terminate();
    this.worker = null;
    for (const task of this.pending.values()) task.reject(reason);
    this.pending.clear();
  }
}

function smooth(param, target, now) {
  param.cancelScheduledValues(now);
  param.setTargetAtTime(target, now, 0.004);
}

function asBuffer(channels) {
  const buffer = new AudioBuffer({ length: channels[0].length, numberOfChannels: channels.length, sampleRate: RATE });
  channels.forEach((data, channel) => buffer.copyToChannel(data, channel));
  return buffer;
}

export class Player {
  context = null;
  speed = 1;
  mode = 'enhanced';
  loop = false;
  monitor = 0.8;
  offset = 0;
  pair = null;

  get playing() { return this.pair !== null; }
  get duration() { return this.source?.duration || 0; }
  // The pattern and waveform stay in the recording's original time base.
  get sourceTime() { return this.position * this.speed; }
  get position() {
    if (!this.playing) return this.offset;
    return this.positionAt(this.context.currentTime);
  }

  positionAt(when) {
    const time = this.offset + Math.max(0, when - this.start);
    return this.loop ? time % this.duration : Math.min(this.duration, time);
  }

  // AudioContext is intentionally created only in response to a user gesture.
  async unlock() {
    if (!this.context) {
      const ctx = this.context = new AudioContext();
      this.master = ctx.createGain();
      this.master.gain.value = this.monitor;
      this.master.connect(ctx.destination);
    }
    if (this.context.state !== 'running') await this.context.resume();
  }

  setTrack(buffer, result, mix) {
    this.pause();
    this.source = buffer;
    this.speed = 1;
    this.offset = 0;
    this.mode = 'enhanced';
    this.setDrums(result, mix);
  }

  setDrums({ drums, peaks, speed, audio, edited, bass }, mix) {
    const source = audio.length ? asBuffer(audio) : this.source;
    const bed = edited.length ? asBuffer(edited) : null;
    const stem = asBuffer([drums]);
    const low = bass ? asBuffer([bass]) : null;
    // Keep the old mix playing until the exact sample where the replacement
    // starts. Repeated take changes must not insert gaps or change tempo.
    const fade = 0.012;
    const previous = this.pair;
    const when = previous ? Math.max(this.context.currentTime + 0.012, previous.ready) : 0;
    const position = previous ? this.positionAt(when) : this.offset;
    const ending = previous && !this.loop && position >= this.duration - 0.001;
    this.offset = Math.min(source.duration, position * this.speed / speed);
    this.speed = speed;
    this.source = source;
    this.stem = stem;
    this.edited = bed;
    this.bass = low;
    this.peaks = peaks;
    this.volume = mix.volume;
    this.bassLevel = mix.bassLevel;
    if (previous && !ending) {
      previous.group.gain.setValueAtTime(1, when);
      previous.group.gain.linearRampToValueAtTime(0, when + fade);
      for (const { node } of previous.voices) node.stop(when + fade + 0.002);
      this.pair = null;
      this.play(when, fade);
    }
  }

  gains() {
    const gain = headroom(this.peaks, this.volume, this.bassLevel);
    const full = this.mode === 'enhanced';
    return {
      source: this.mode === 'original' || (full && !this.edited) ? gain : 0,
      edited: full ? gain : 0,
      stem: full || this.mode === 'drums' ? gain * drumGain(this.volume) : 0,
      bass: full || this.mode === 'bass' ? gain * this.bassLevel : 0
    };
  }

  updateMix(mode, { volume, bassLevel }) {
    this.mode = mode;
    this.volume = volume;
    this.bassLevel = bassLevel;
    if (!this.playing) return;
    const gains = this.gains();
    this.pair.voices.forEach(({ level, name }) => smooth(level.gain, gains[name], this.context.currentTime));
  }

  setMonitor(volume) {
    this.monitor = volume;
    if (this.master) smooth(this.master.gain, volume, this.context.currentTime);
  }

  setLoop(loop) {
    const current = this.position;
    this.loop = loop;
    if (this.playing) this.seek(current);
  }

  play(when, fade = 0.004) {
    if (!this.source || this.playing) return;
    const ctx = this.context;
    if (when == null && this.offset >= this.duration - 0.001) this.offset = 0;
    const start = this.start = when ?? ctx.currentTime + 0.009;
    const group = ctx.createGain();
    group.gain.setValueAtTime(0, start);
    group.gain.linearRampToValueAtTime(1, start + fade);
    group.connect(this.master);
    const gains = this.gains();
    const voices = Object.keys(gains).filter(name => this[name]).map(name => {
      const node = ctx.createBufferSource(), level = ctx.createGain();
      node.buffer = this[name];
      node.loop = this.loop;
      level.gain.value = gains[name];
      node.connect(level).connect(group);
      node.start(start, this.offset);
      return { node, level, name };
    });
    const pair = this.pair = { group, voices, ready: start + fade };
    voices[0].node.onended = () => {
      group.disconnect();
      if (this.pair === pair) {
        this.pair = null;
        this.offset = 0;
        this.onEnd?.();
      }
    };
  }

  pause() {
    if (!this.playing) return;
    this.offset = this.position;
    const { voices, group } = this.pair;
    this.pair = null;
    const now = this.context.currentTime;
    group.gain.cancelScheduledValues(now);
    group.gain.setValueAtTime(group.gain.value, now);
    group.gain.linearRampToValueAtTime(0, now + 0.006);
    for (const { node } of voices) node.stop(now + 0.008);
  }

  seek(seconds) {
    const resume = this.playing;
    this.pause();
    this.offset = Math.max(0, Math.min(seconds, this.duration));
    if (resume) this.play();
  }
}
