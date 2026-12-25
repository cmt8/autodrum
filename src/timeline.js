import { barAt, beatAt, stepAt, DRUMS } from './groove.js';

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
      this.hover.dataset.time = timecode(time);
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
    this.root.setAttribute('aria-valuemax', String(track.duration));
    this.time = 0;
    this.timeLabel = null;
    const sorted = track.peaks.slice().sort();
    this.normal = sorted[Math.floor(0.995 * sorted.length)] || 1;
    this.dense = sorted[sorted.length >> 1] > 0.57 * this.normal;
    $('duration').textContent = timecode(Math.round(track.duration));
  }

  setPattern(pattern, muted) {
    const division = pattern.map.division;
    if (division !== this.pattern?.map.division) {
      for (const row of this.rows) {
        const steps = row.querySelector('.steps');
        steps.replaceChildren();
        for (let i = 0; i < 4 * division; i++) {
          const step = document.createElement('div');
          step.className = 'step';
          step.toggleAttribute('data-first', i % division === 0);
          step.toggleAttribute('data-last', i % division === division - 1 && i < 4 * division - 1);
          steps.appendChild(step);
        }
      }
    }
    this.pattern = pattern;
    this.muted = muted;
    this.measures = Array.from({ length: pattern.map.count }, () => []);
    for (const hit of pattern.hits) this.measures[hit.bar].push(hit);
    $('bars').textContent = pattern.map.count;
    this.currentBar = this.currentStep = -1;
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
    const skip = beatPixels >= 9 ? 1 : 4 * Math.max(1, Math.ceil(7 / beatPixels));
    for (let i = 0; i < map.count * 4; i += skip) {
      const t = beatAt(map, i);
      if (t < 0 || t > duration) continue;
      const x = Math.round(this.x(t / duration));
      ctx.fillStyle = i % 4 === 0 ? '#ffffff12' : '#ffffff08';
      ctx.fillRect(x, 26, 1, height - 26);
      ctx.fillStyle = i % 4 === 0 ? '#ffffff47' : '#ffffff25';
      ctx.fillRect(x, 25, 1, i % 4 === 0 ? 6 : 3);
    }
    const interval = [0.5, 1, 2, 4, 5, 8, 10, 15, 20, 30, 45, 60, 90, 120, 180, 300, 600, 1200, 3600]
      .find(n => n * span / duration >= (width < 500 ? 58 : 92)) || 3600;
    ctx.font = '500 ' + (width < 500 ? 10 : 11) + 'px Plex, monospace';
    ctx.fillStyle = '#9598a2';
    ctx.textBaseline = 'middle';
    for (let t = 0; t <= duration + 0.01; t += interval) {
      const x = this.x(t / duration);
      ctx.textAlign = t === 0 ? 'left' : x > width - 32 ? 'right' : 'center';
      ctx.fillText(timecode(t), x, 15);
    }

    const center = (height + 11) / 2;
    const half = (height - 61) / 2;
    const bars = Math.floor(span / (width < 560 ? 2.5 : 3.25));
    const stride = span / bars;
    const weight = Math.max(1, stride - (width < 560 ? 0.82 : 1));
    const gradient = ctx.createLinearGradient(0, center - half, 0, center + half);
    gradient.addColorStop(0, '#ffb07b');
    gradient.addColorStop(0.42, '#ff8046');
    gradient.addColorStop(0.53, '#ff7639');
    gradient.addColorStop(1, '#ec5526');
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

    // Three compact lanes share the pattern colors. Accumulate very dense
    // recordings into a single mark per pixel to keep the overview legible.
    const colors = this.rows.map(row => getComputedStyle(row).getPropertyValue('--hit').trim());
    const previous = [-5, -5, -5];
    const mark = Math.max(1, Math.min(4, beatPixels * 0.3));
    for (const hit of hits) {
      if (this.muted.has(hit.instrument)) continue;
      const lane = DRUMS.indexOf(hit.instrument);
      const x = Math.round(this.x(hit.frame / sampleRate / duration));
      if (previous[lane] === x) continue;
      previous[lane] = x;
      ctx.fillStyle = colors[lane];
      ctx.globalAlpha = (hit.support ? 0.48 : 0.82) * Math.min(1, 0.44 + beatPixels / 8);
      ctx.fillRect(x - mark / 2, height - 18 + 4 * lane, mark, 2);
    }
    ctx.globalAlpha = 1;
    this.update(this.time, this.playing);
  }

  update(time, playing) {
    if (!this.track || !this.pattern) return;
    this.time = time;
    this.playing = playing;
    this.head.style.left = this.x(time / this.track.duration) + 'px';
    if (this.timeLabel !== Math.floor(time)) {
      this.timeLabel = Math.floor(time);
      $('elapsed').textContent = timecode(time);
      this.root.setAttribute('aria-valuenow', time.toFixed(2));
      this.root.setAttribute('aria-valuetext', timecode(time) + ' of ' + $('duration').textContent);
    }
    const { map } = this.pattern;
    const bar = barAt(time + 0.00001, map);
    const step = playing ? stepAt(time, map, bar) : -1;
    const change = this.currentBar !== bar;
    if (change) {
      this.currentBar = bar;
      $('bar').textContent = bar + 1;
      $('bar-prev').disabled = bar === 0;
      $('bar-next').disabled = bar === map.count - 1;
      for (const row of this.rows) {
        const kind = row.dataset.drum;
        row.classList.toggle('silent', this.muted.has(kind));
        const steps = row.querySelector('.steps');
        const strikes = this.measures[bar].filter(h => h.instrument === kind);
        for (const step of steps.children) step.className = 'step';
        for (const hit of strikes) {
          const node = steps.children[hit.step];
          node.classList.add('hit');
          if (hit.support) node.classList.add('support');
          else if (hit.role === 'answer' && hit.gain < this.track.level * 0.6) node.classList.add('ghost');
        }
        steps.setAttribute('aria-label', row.querySelector('.instrument').textContent.trim() + ' steps ' +
          (strikes.map(h => h.step + 1).join(', ') || 'none'));
      }
    }
    if (change || step !== this.currentStep) {
      for (const row of this.rows) {
        const cells = row.querySelector('.steps').children;
        cells[this.currentStep]?.classList.remove('current');
        cells[step]?.classList.add('current');
      }
      this.currentStep = step;
    }
  }
}
