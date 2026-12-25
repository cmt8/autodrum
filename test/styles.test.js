import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../docs/src/analysis.js';
import { arrange, adjustTiming, barAt, beatAt, DEFAULT_MIX, stepAt } from '../docs/src/groove.js';
import { encodeWav, headroom, prepareMix, renderDrums } from '../docs/src/render.js';
import { playbackHits, speedUp } from '../docs/src/resample.js';
import { rate, kit, pulseTrain } from './fixtures.js';

const hyper = { ...DEFAULT_MIX, style: 'hyperpop' };
const primary = hit => hit.instrument !== 'perc';

function clockTrack(beats, triplets = false) {
  const points = Float64Array.from({ length: 4 * beats + 1 }, (_, i) => 0.07 + i * 0.5 + Math.sin(i) * 0.027);
  const duration = points.at(-1);
  return {
    duration, sampleRate: rate, length: Math.round(duration * rate),
    grid: { bpm: 120, anchor: points[0], points, beatsPerBar: beats, triplets, halfTime: false },
    energy: new Float32Array(Math.ceil(duration * 20)).fill(1), level: 0.2, events: []
  };
}

test('Hyperpop follows the same accents, uses finer rolls and protects strong original snares', () => {
  const track = analyze(pulseTrain({ bpm: 120, bars: 8, offset: 0.1 }), rate);
  const normal = arrange(track, track.grid, 0.6);
  const fast = arrange(track, track.grid, 0.6, hyper);
  assert.equal(normal.map.speed, 1);
  assert.equal(fast.map.speed, 1.2);
  assert.equal(fast.map.division, 8);
  assert.ok(fast.hits.length > normal.hits.length * 2);
  assert.ok(fast.hits.some(h => h.role === 'roll' && h.step % 2));
  assert.ok(fast.hits.some(h => h.role === 'chop'));
  assert.ok(fast.hits.some(h => h.role === 'bounce'));
  const more = arrange(track, track.grid, 1, hyper);
  assert.ok(more.hits.length > fast.hits.length);
  const originalSnares = Array.from({ length: 16 }, (_, i) => 0.6 + i);
  for (const { hits } of [fast, more]) {
    for (const [i, hit] of hits.entries()) {
      assert.ok(hit.frame >= 0 && hit.frame < track.length);
      assert.ok(hit.frame >= (hits[i - 1]?.frame ?? 0));
      assert.ok(hit.step >= 0 && hit.step < 32 && hit.gain > 0);
      if (hit.instrument === 'snare') {
        assert.ok(originalSnares.every(t => Math.abs(t - hit.frame / rate) > 0.07));
      }
    }
  }
  assert.deepEqual(arrange(track, track.grid, 0.6, hyper), fast);
  assert.deepEqual(arrange(track, track.grid, 0.6), normal);
});

test('cross rhythms divide each moving bar in beat coordinates without re-quantizing the kit', () => {
  for (const beats of [3, 4]) for (const triplets of [true, false]) {
    const track = clockTrack(beats, triplets);
    for (const mix of [DEFAULT_MIX, hyper]) {
      const basic = arrange(track, track.grid, 0.6, mix);
      for (const poly of [3, 5]) {
        const { map, hits } = arrange(track, track.grid, 0.6, { ...mix, poly });
        const count = poly === 5 ? 5 : beats === 3 ? 4 : 3;
        assert.equal(map.poly, count);
        assert.equal(map.division, (triplets ? 3 : 4) * (map.hyper ? 2 : 1));
        assert.deepEqual(hits.filter(primary), basic.hits);
        const cross = hits.filter(h => !primary(h));
        assert.equal(cross.length, map.count * count);
        for (const h of cross) {
          const index = (h.bar + h.step / count) * beats;
          const left = Math.floor(index);
          const t = beatAt(map, left) + (index - left) * (beatAt(map, left + 1) - beatAt(map, left));
          assert.equal(h.frame, Math.round(t * rate));
          assert.equal(barAt(t + 0.0001, map), h.bar);
          assert.equal(stepAt(t + 0.0001, map, h.bar, true), h.step);
        }
      }
    }
  }
});

test('muting percussion or lowering its level to zero removes only that layer', () => {
  const track = clockTrack(4);
  const render = (mix, muted) => {
    const pattern = arrange(track, track.grid, 0.6, mix);
    return renderDrums(track.length, kit, pattern.hits, muted);
  };
  const normal = render(hyper);
  const withCross = { ...hyper, poly: 5 };
  assert.deepEqual(render(withCross, ['perc']), normal);
  assert.deepEqual(render({ ...withCross, polyLevel: 0 }), normal);
  const cross = render(withCross, ['snare', 'kick', 'hat']);
  assert.ok(cross.some(x => Math.abs(x) > 0.1));
  const combined = render(withCross);
  assert.ok(combined.every((x, i) => Math.abs(x - normal[i] - cross[i]) < 1e-6));
});

test('silent passages stay open and a nudge moves all lanes including uneven upbeats', () => {
  const track = clockTrack(3);
  const { grid } = track;
  grid.upbeats = grid.points.slice(0, -1).map((t, i) => t + 0.57 * (grid.points[i + 1] - t));
  grid.spans = [[grid.points[3], grid.points[6]], [grid.points[9], grid.points[12]]];
  const mix = { ...hyper, poly: 3 };
  const normal = arrange(track, grid, 0.7, mix);
  assert.ok(normal.hits.every(h => h.bar === 1 || h.bar === 3));
  assert.ok(normal.hits.some(h => h.instrument === 'perc'));
  const delta = 0.01 * mix.speed;
  const { bpm, anchor, beatsPerBar, halfTime, triplets } = grid;
  const shifted = adjustTiming(grid, { bpm, anchor: anchor + delta, beatsPerBar, halfTime, triplets }, delta);
  const after = arrange(track, shifted, 0.7, mix);
  assert.deepEqual(after.map.upbeats, grid.upbeats.map(t => t + delta));
  assert.deepEqual(after.hits, normal.hits.map(h => ({ ...h, frame: h.frame + Math.round(delta * rate) })));
  assert.equal(stepAt(grid.upbeats[3] + delta, after.map, 1), 4);
});

test('varispeed raises pitch without a leading delay, channel bleed or high-frequency aliasing', () => {
  const length = 44117;
  const tone = (frequency, i) => 0.7 * Math.sin(2 * Math.PI * frequency * i / rate);
  const x = Float32Array.from({ length }, (_, i) => tone(440, i));
  const impulse = new Float32Array(length);
  impulse[13230] = 1;
  const source = [x, impulse];
  assert.equal(speedUp(source, 1), source);
  assert.throws(() => speedUp(source, 2), RangeError);
  for (const speed of [1.05, 1.2, 1.35, 1.5]) {
    const [pitched, click] = speedUp(source, speed);
    assert.equal(pitched.length, Math.round(length / speed));
    assert.equal(pitched.length, click.length);
    const max = click.reduce((i, v, j) => Math.abs(v) > Math.abs(click[i]) ? j : i, 0);
    assert.equal(max, Math.round(13230 / speed));
    assert.ok(click.slice(0, max - 20).every(x => x === 0));
    for (let i = 24; i < pitched.length - 24; i += 53) {
      assert.ok(Math.abs(pitched[i] - tone(440 * speed, i)) < 0.0001);
    }
  }
  const high = x.map((_, i) => tone(19000, i));
  const [filtered] = speedUp([high], 1.5);
  assert.ok(filtered.slice(24, -24).every(x => Math.abs(x) < 0.001));
});

test('the sped-up mix minus its drum stem recovers the pitched source to one PCM unit', () => {
  const track = clockTrack(4);
  const speed = 1.35, volume = 0.75;
  const { hits } = arrange(track, track.grid, 0.9, { ...hyper, speed, poly: 5 });
  const outputHits = playbackHits(hits, speed);
  assert.ok(outputHits.every((h, i) => Math.abs(h.frame - hits[i].frame / speed) <= 0.5));
  const x = Float32Array.from({ length: track.length }, (_, i) => 0.47 * Math.sin(i * 0.047));
  const song = speedUp([x, x.map(v => -v / 2)], speed);
  const drums = renderDrums(song[0].length, kit, outputHits);
  const { peaks } = prepareMix(song, drums, rate);
  const gain = headroom(peaks, volume);
  const samples = stem => new Int16Array(encodeWav(song, drums, rate, volume, gain, stem), 44);
  const mix = samples(false), stem = samples(true);
  assert.equal(mix.length, 2 * stem.length);
  for (let i = 0; i < mix.length; i++) {
    const frame = i >> 1;
    assert.ok(Math.abs(mix[i]) <= 32047);
    assert.ok(Math.abs(mix[i] - stem[frame] - song[i % 2][frame] * 32767 * gain) <= 1.001);
  }
});

test('a nudge on a steady song keeps the detected accents and shifts every voice exactly once', () => {
  const track = analyze(pulseTrain({ bpm: 120, offset: 0.12, bars: 6, snareDelay: 0.012 }), rate);
  const { grid } = track;
  assert.ok(grid.accents && !grid.points);
  const settings = { bpm: grid.bpm, anchor: grid.anchor, halfTime: grid.halfTime, triplets: false };
  assert.equal(adjustTiming(grid, settings, 0), grid);
  const mix = { ...hyper, poly: 5 };
  const normal = arrange(track, grid, 0.6, mix);
  const shifted = adjustTiming(grid, { ...settings, anchor: grid.anchor + 0.01 }, 0.01);
  const after = arrange(track, shifted, 0.6, mix);
  assert.equal(after.map.start, normal.map.start + 0.01);
  assert.deepEqual(after.hits, normal.hits.map(h => ({ ...h, frame: h.frame + 441 })));
});
