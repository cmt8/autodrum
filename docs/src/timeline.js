import { barAt, beatAt, stepAt, stepPosition, LANES } from './groove.js';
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
      return bound((x - this.pad) / this.span);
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

  setTrack(track) {
    this.track = track;
    this.time = 0;
    this.timeLabel = null;
    const sorted = track.peaks.slice().sort();
    this.normal = sorted[Math.floor(0.995 * sorted.length)] || 1;
    this.dense = sorted[sorted.length >> 1] > 0.57 * this.normal;
  }

  setPattern(pattern, muted, bassLevel) {
    const { division, beats, poly, speed, hyper } = pattern.map;
    const duration = this.track.duration / speed;
    this.root.setAttribute('aria-valuemax', String(duration));
    $('duration').textContent = timecode(Math.round(duration));
    this.timeLabel = null;
    $('patterns').classList.toggle('rapid', hyper);
    if (division !== this.pattern?.map.division || beats !== this.pattern?.map.beats ||
        poly !== this.pattern?.map.poly) {
      for (const row of this.rows) {
        const cross = row.dataset.drum === 'perc';
        row.hidden = cross ? !poly : row.dataset.drum === 'bass' && !hyper;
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
    this.edits = this.measures.map(() => []);
    if (pattern.loop) {
      for (const note of pattern.loop.notes) this.notes[note.bar].push(note);
      for (const edit of pattern.loop.edits) this.edits[edit.bar].push(edit);
    }
    $('bars').textContent = pattern.map.count;
    this.currentBar = this.currentStep = this.currentCross = -1;
    this.draw();
  }

  x(fraction) { return this.pad + fraction * this.span; }

  draw() {
    if (!this.track || !this.pattern) return;
    const width = this.root.clientWidth, height = this.root.clientHeight;
    if (!width || !height) return;
    const scale = Math.min(3, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(width * scale);
    this.canvas.height = Math.round(height * scale);
    const ctx = this.canvas.getContext('2d');
    ctx.scale(scale, scale);
    const { duration, peaks, sampleRate } = this.track;
    const { hits, map } = this.pattern;
    this.pad = width < 500 ? 12 : 17;
    this.span = width - 2 * this.pad;
    const { span, pad } = this;

    // Beat lines thin out on long songs. The top ruler always stays in seconds.
    const beatPixels = map.beat / duration * span;
    const skip = beatPixels >= 9 ? 1 : map.beats * Math.max(1, Math.ceil(7 / beatPixels));
    for (let i = 0; i < map.count * map.beats; i += skip) {
      const t = beatAt(map, i);
      if (t < 0 || t > duration) continue;
      const x = Math.round(this.x(t / duration));
      ctx.fillStyle = i % map.beats === 0 ? '#ffffff12' : '#ffffff08';
      ctx.fillRect(x, 26, 1, height - 26);
      ctx.fillStyle = i % map.beats === 0 ? '#ffffff47' : '#ffffff25';
      ctx.fillRect(x, 25, 1, i % map.beats === 0 ? 6 : 3);
    }
    const outputTime = duration / map.speed;
    const interval = [1, 2, 4, 5, 8, 10, 15, 20, 30, 45, 60, 90, 120, 180, 300, 600, 1200, 3600]
      .find(n => n * span / outputTime >= (width < 500 ? 58 : 92)) || 3600;
    ctx.font = '500 ' + (width < 500 ? 10 : 11) + 'px Plex, monospace';
    ctx.fillStyle = '#9598a2';
    ctx.textBaseline = 'middle';
    for (let t = 0; t <= outputTime + 0.01; t += interval) {
      const x = this.x(t / outputTime);
      ctx.textAlign = t === 0 ? 'left' : x > width - 32 ? 'right' : 'center';
      ctx.fillText(timecode(t), x, 15);
    }

    const center = (height + (map.hyper ? 7 : 11)) / 2;
    const half = (height - (map.hyper ? 69 : 61)) / 2;
    const bars = Math.floor(span / (width < 560 ? 2.5 : 3.25));
    const stride = span / bars;
    const weight = Math.max(1, stride - (width < 560 ? 0.82 : 1));
    const gradient = ctx.createLinearGradient(0, center - half, 0, center + half);
    gradient.addColorStop(0, map.hyper ? '#ffc797' : '#ffb07b');
    gradient.addColorStop(0.42, map.hyper ? '#ff7e78' : '#ff8046');
    gradient.addColorStop(0.53, map.hyper ? '#ff659d' : '#ff7639');
    gradient.addColorStop(1, map.hyper ? '#bc7bff' : '#ec5526');
    ctx.fillStyle = gradient;
    // A peak-only waveform becomes a solid rectangle on a limited master.
    // Use the local RMS contour for contrast when most peaks approach full scale.
    const { energy } = this.track;
    const contour = new Float32Array(bars);
    for (let i = 0; i < bars; i++) {
      let peak = 0, mean = 0;
      const start = Math.floor(i / bars * peaks.length);
      const end = Math.ceil((i + 1) / bars * peaks.length);
      for (let k = start; k < end; k++) {
        peak = Math.max(peak, peaks[k]);
        mean += peaks[k];
      }
      const linear = (0.7 * peak + 0.3 * mean / (end - start)) / this.normal;
      contour[i] = linear;
      if (this.dense) {
        const left = Math.floor(i * energy.length / bars);
        const right = Math.ceil((i + 1) * energy.length / bars);
        let sum = 0;
        for (let k = left; k < right; k++) sum += energy[k] ** 2;
        contour[i] = 0.18 * linear + 0.82 * Math.sqrt(sum / (right - left));
      }
    }
    const sorted = this.dense ? contour.slice().sort() : null;
    const ceiling = sorted?.[Math.floor(bars * 0.99)] || 1;
    const exponent = sorted ? Math.min(4.8, Math.max(0.82,
      Math.log(0.68) / Math.log(Math.min(0.99, sorted[bars >> 1] / ceiling)))) : 0.51;
    for (let i = 0; i < bars; i++) {
      const h = Math.max(1, Math.pow(bound(contour[i] / ceiling), exponent) * half);
      const x = pad + (i + 0.5) * stride;
      ctx.beginPath();
      ctx.roundRect(x - weight / 2, center - h, weight, h * 2, weight / 2);
      ctx.fill();
    }

    // Compact lanes share the pattern colors. Accumulate very dense
    // recordings into a single mark per pixel to keep the overview legible.
    const colors = this.rows.map(row => getComputedStyle(row).getPropertyValue('--hit').trim());
    const previous = LANES.map(() => -5);
    const mark = Math.max(1, Math.min(4, beatPixels * 0.3));
    for (const hit of hits) {
      if (!hit.gain || this.muted.has(hit.instrument)) continue;
      const lane = LANES.indexOf(hit.instrument);
      const x = Math.round(this.x(hit.frame / sampleRate / duration));
      if (previous[lane] === x) continue;
      previous[lane] = x;
      ctx.fillStyle = colors[lane];
      ctx.globalAlpha = (hit.support ? 0.48 : 0.82) * Math.min(1, 0.44 + beatPixels / 8);
      ctx.fillRect(x - mark / 2, height - (map.poly ? 21 : 18) - (map.hyper ? 4 : 0) + 4 * lane, mark, 2);
    }
    if (map.hyper) {
      const pixels = span / (sampleRate * duration);
      ctx.globalAlpha = Math.min(0.85, 0.45 + beatPixels / 12);
      ctx.fillStyle = '#fc81bc';
      for (const edit of this.pattern.loop.edits) {
        ctx.fillRect(pad + pixels * edit.frame, 27, Math.max(1, (edit.end - edit.frame) * pixels), 2);
      }
      ctx.fillStyle = colors[LANES.indexOf('bass')];
      if (!this.bassOff) for (const note of this.pattern.loop.notes) {
        ctx.fillRect(pad + pixels * note.frame, height - 9 - Number(note.upper),
          Math.max(0.65, (note.end - note.frame) * pixels - 1), 2);
      }
    }
    ctx.globalAlpha = 1;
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
    if (map.hyper) {
      const frame = time * this.track.sampleRate;
      const edit = this.edits[bar].find(e => frame >= e.frame && frame < e.end);
      const section = edit?.type || this.pattern.loop.sections[bar] || 'Rest';
      if (section !== this.section) {
        this.section = section;
        $('section-label').classList.toggle('effect', Boolean(edit));
        $('section-label').textContent = section;
      }
    }
    if (change) {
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
