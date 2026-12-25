import { barAt, beatAt, stepAt, stepPosition } from './groove.js';
import { noteName } from './loop.js';

export const timecode = seconds => {
  const s = Math.max(0, Math.floor(seconds));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};

const bound = x => Math.max(0, Math.min(1, x));
const $ = id => document.getElementById(id);

export class Timeline {
  root = $('timeline');
  canvas = $('waveform');
  head = $('cursor');
  hover = $('hover-time');
  rows = Array.from(document.querySelectorAll('[data-drum]'));
  currentBar = -1;
  currentStep = -1;
  currentCross = -1;
  time = 0;

  constructor(seek) {
    const pointer = e => {
      const x = e.clientX - this.root.getBoundingClientRect().left;
      const fraction = bound((x - this.pad) / this.span);
      // A bar line can fall between two pixels. Resolve a click on the
      // line to its downbeat, with a short time cap on long recordings.
      const { map } = this.pattern, { duration } = this.track;
      const seconds = duration * fraction;
      const bar = barAt(seconds, map);
      const tolerance = Math.min(map.beat / 16, duration / this.span);
      if (fraction > 0 && fraction < 1) {
        for (const index of [bar, bar + 1]) {
          const beat = beatAt(map, index * map.beats);
          if (beat >= 0 && beat < duration && Math.abs(beat - seconds) <= tolerance) return beat / duration;
        }
      }
      return fraction;
    };
    const scrub = e => {
      if (!this.track) return;
      const percent = pointer(e);
      const time = percent * this.track.duration;
      this.hover.dataset.time = timecode(time / this.pattern.map.speed);
      this.hover.style.left = this.x(percent) + 'px';
      this.hover.style.setProperty('--shift', percent < 0.06 ? '-25%' : percent > 0.94 ? '-75%' : '-50%');
      this.hover.hidden = false;
      if (this.root.hasPointerCapture(e.pointerId)) seek(time);
    };
    this.root.addEventListener('pointerdown', e => {
      if (e.button === 0 && this.track) {
        this.root.setPointerCapture(e.pointerId);
        scrub(e);
      }
    });
    this.root.addEventListener('pointermove', scrub);
    const hide = () => { this.hover.hidden = true; };
    for (const name of ['pointerup', 'pointerleave', 'pointercancel']) this.root.addEventListener(name, hide);
    new ResizeObserver(() => this.draw()).observe(this.root);
    document.fonts.ready.then(() => this.draw());
  }

  setTrack(track, previews) {
    this.previews = previews;
    this.solo = null;
    this.silent = false;
    this.track = track;
    this.time = 0;
    this.timeLabel = null;
    const sorted = track.peaks.slice().sort();
    this.normal = sorted[Math.floor(0.995 * sorted.length)] || 1;
    this.dense = sorted[sorted.length >> 1] > 0.57 * this.normal;
  }

  listen(mode, mix, previews = this.previews) {
    this.previews = previews;
    const solo = previews?.[mode] || null;
    const silent = (mode === 'drums' && !mix.volume) || (mode === 'bass' && !mix.bassLevel);
    if (solo === this.solo && silent === this.silent) return;
    this.solo = solo;
    this.silent = silent;
    this.draw();
  }

  setPattern(pattern, muted, bassLevel) {
    const { division, beats, poly, speed, hyper } = pattern.map;
    const duration = this.track.duration / speed;
    this.root.setAttribute('aria-valuemax', String(duration));
    $('duration').textContent = timecode(Math.round(duration));
    this.timeLabel = null;
    $('patterns').classList.toggle('rapid', hyper);
    this.rows.find(row => row.dataset.drum === 'bass').hidden = !pattern.loop;
    if (division !== this.pattern?.map.division || beats !== this.pattern?.map.beats ||
        poly !== this.pattern?.map.poly) {
      for (const row of this.rows) {
        const cross = row.dataset.drum === 'perc';
        if (cross) row.hidden = !poly;
        const steps = row.querySelector('.steps');
        steps.replaceChildren();
        const count = cross ? poly : beats * division;
        for (let i = 0; i < count; i++) {
          const step = document.createElement('div');
          step.className = 'step';
          step.toggleAttribute('data-first', !cross && i % division === 0);
          step.toggleAttribute('data-last', !cross && i % division === division - 1 && i < count - 1);
          steps.appendChild(step);
        }
      }
    }
    this.pattern = pattern;
    this.muted = muted;
    this.bassOff = muted.has('bass') || !bassLevel;
    this.measures = Array.from({ length: pattern.map.count }, () => []);
    for (const hit of pattern.hits) this.measures[hit.bar].push(hit);
    this.notes = this.measures.map(() => []);
    if (pattern.loop) {
      for (const note of pattern.loop.notes) this.notes[note.bar].push(note);
    }
    $('bars').textContent = pattern.map.count;
    this.currentBar = this.currentStep = this.currentCross = -1;
    this.draw();
  }

  x(fraction) { return this.pad + fraction * this.span; }

  draw() {
    if (!this.track || !this.pattern) return;
    // The responsive deck can have a fractional width. Keep the pointer,
    // canvas and sample cursor in the same CSS coordinate system.
    const { width, height } = this.root.getBoundingClientRect();
    if (!width || !height) return;
    const scale = Math.min(3, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(width * scale);
    this.canvas.height = Math.round(height * scale);
    const ctx = this.canvas.getContext('2d');
    ctx.scale(this.canvas.width / width, this.canvas.height / height);
    const { duration, energy } = this.track;
    const { map } = this.pattern;
    const peaks = this.solo || this.track.peaks;
    const dense = this.dense && !this.solo;
    const normal = this.solo ? Math.max(...peaks) || 1 : this.normal;
    this.pad = 4;
    this.span = width - 2 * this.pad;
    const { span, pad } = this;

    // Beat ticks sit above the waveform. On long tracks, skip marks that would merge.
    const beatPixels = map.beat / duration * span;
    const skip = beatPixels >= 9 ? 1 : map.beats * Math.max(1, Math.ceil(7 / beatPixels));
    for (let i = 0; i < map.count * map.beats; i += skip) {
      const t = beatAt(map, i);
      if (t < 0 || t > duration) continue;
      const x = Math.round(this.x(t / duration));
      const first = i % map.beats === 0;
      ctx.fillStyle = first ? '#9ea6b8' : '#cdd1dd';
      ctx.fillRect(x, 6, 1, first ? 7 : 3);
    }
    const center = height / 2 + 5;
    const half = Math.max(1, center - 20);
    const bars = Math.max(1, Math.floor(span / (width < 560 ? 2.7 : 3.7)));
    const stride = span / bars;
    const weight = Math.max(1, stride - (width < 560 ? 1 : 1.4));
    const style = getComputedStyle(this.root);
    ctx.fillStyle = style.getPropertyValue('--accent').trim();
    // A peak-only waveform becomes a solid rectangle on a limited master.
    // Use the local RMS contour for contrast when most peaks approach full scale.
    const contour = new Float32Array(bars);
    for (let i = 0; i < bars; i++) {
      let peak = 0, mean = 0;
      const start = Math.floor(i / bars * peaks.length);
      const end = Math.ceil((i + 1) / bars * peaks.length);
      for (let k = start; k < end; k++) {
        peak = Math.max(peak, peaks[k]);
        mean += peaks[k];
      }
      const linear = (0.7 * peak + 0.3 * mean / (end - start)) / normal;
      contour[i] = linear;
      if (dense) {
        const left = Math.floor(i * energy.length / bars);
        const right = Math.ceil((i + 1) * energy.length / bars);
        let sum = 0;
        for (let k = left; k < right; k++) sum += energy[k] ** 2;
        contour[i] = 0.18 * linear + 0.82 * Math.sqrt(sum / (right - left));
      }
    }
    const sorted = dense ? contour.slice().sort() : null;
    const ceiling = sorted?.[Math.floor(bars * 0.99)] || 1;
    const exponent = sorted ? Math.min(4.8, Math.max(0.82,
      Math.log(0.68) / Math.log(Math.min(0.99, sorted[bars >> 1] / ceiling)))) : 0.51;
    for (let i = 0; i < bars; i++) {
      const h = this.silent ? 1 : Math.max(1, Math.pow(bound(contour[i] / ceiling), exponent) * half);
      const x = pad + (i + 0.5) * stride;
      ctx.beginPath();
      ctx.roundRect(x - weight / 2, center - h, weight, h * 2, weight / 2);
      ctx.fill();
    }

    this.update(this.time, this.playing);
  }

  showBass(bar, steps) {
    const roll = $('bass-notes');
    const { map } = this.pattern;
    const width = 100 / (map.beats * map.division);
    roll.replaceChildren();
    const pitches = [];
    for (const note of this.notes[bar]) {
      steps.children[note.step].classList.add('hit');
      const node = document.createElement('span');
      const end = stepPosition(note.end / this.track.sampleRate, map, bar);
      node.className = note.slide ? 'note slide' : 'note';
      node.style.left = width * note.step + '%';
      node.style.width = width * Math.max(0.4, end - note.step) + '%';
      node.style.bottom = 55 * bound(Math.log2(note.hz / 36) / 2) + '%';
      const pitch = noteName(note.hz);
      node.title = (note.slide ? noteName(note.from) + ' → ' : '') +
        pitch + ' · ' + note.hz.toFixed(1) + ' Hz';
      node.dataset.name = pitch;
      pitches.push(pitch);
      roll.appendChild(node);
    }
    steps.setAttribute('aria-label', 'Bass notes ' + (pitches.join(', ') || 'none'));
  }

  update(time, playing) {
    if (!this.track || !this.pattern) return;
    this.time = time;
    this.playing = playing;
    this.head.style.left = this.x(time / this.track.duration) + 'px';
    const { map } = this.pattern;
    const elapsed = time / map.speed;
    if (this.timeLabel !== Math.floor(elapsed) || !playing) {
      this.timeLabel = Math.floor(elapsed);
      $('elapsed').textContent = timecode(elapsed);
      this.root.setAttribute('aria-valuenow', elapsed.toFixed(2));
      this.root.setAttribute('aria-valuetext', timecode(elapsed) + ' of ' + $('duration').textContent);
    }
    const bar = barAt(time + 0.00001, map);
    const step = playing ? stepAt(time, map, bar) : -1;
    const cross = playing && map.poly ? stepAt(time, map, bar, true) : -1;
    const change = this.currentBar !== bar;
    if (change) {
      if (this.pattern.loop) $('section-label').textContent = this.pattern.loop.sections[bar] || 'Rest';
      this.currentBar = bar;
      $('bar').textContent = bar + 1;
      $('bar-prev').disabled = bar === 0;
      $('bar-next').disabled = bar === map.count - 1;
      for (const row of this.rows) {
        const kind = row.dataset.drum;
        row.classList.toggle('silent', this.muted.has(kind) || (kind === 'perc' && !map.polyLevel) ||
          (kind === 'bass' && this.bassOff));
        const steps = row.querySelector('.steps');
        const strikes = this.measures[bar].filter(h => h.instrument === kind);
        for (const step of steps.children) step.className = 'step';
        if (kind === 'bass') {
          this.showBass(bar, steps);
          continue;
        }
        for (const hit of strikes) {
          const node = steps.children[hit.step];
          node.classList.add('hit');
          if (hit.role === 'chop' || hit.role === 'roll') node.classList.add('roll');
          if (hit.support) node.classList.add('support');
          else if (hit.role === 'answer' && hit.gain < this.track.level * 0.6) node.classList.add('ghost');
        }
        steps.setAttribute('aria-label', row.querySelector('.instrument').textContent.trim() + ' steps ' +
          (strikes.map(h => h.step + 1).join(', ') || 'none'));
      }
    }
    if (change || step !== this.currentStep || cross !== this.currentCross) {
      for (const row of this.rows) {
        const cells = row.querySelector('.steps').children;
        const perc = row.dataset.drum === 'perc';
        cells[perc ? this.currentCross : this.currentStep]?.classList.remove('current');
        cells[perc ? cross : step]?.classList.add('current');
      }
      this.currentStep = step;
      this.currentCross = cross;
    }
  }
}
