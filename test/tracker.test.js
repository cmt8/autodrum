import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../docs/src/analysis.js';
import { adjustTiming, arrange, barAt, beatAt, stepAt } from '../docs/src/groove.js';
import { applyEnvelope, drumGain, headroom, measurePeaks, prepareMix } from '../docs/src/render.js';
import { rate, strike } from './fixtures.js';

// Generate an independent reference clock, then deliberately move the beat
// at four edits. A loud, modulated midrange signal continues through the
// non-rhythmic intro and drum break. No imported music is used in the tests.
function movingPulse(bpm, triplets, cycle = 2) {
  const times = [];
  let t = 3.24;
  for (let i = 0; i < 80; i++) {
    if (i === 20 || i === 48) t += 0.115;
    if (i === 32 || i === 64) t -= 0.0851;
    times.push(t);
    t += 60 / bpm * (1 + 0.019 * Math.sin(i * 0.25) - 0.015 * Math.cos(i * 0.138));
  }
  const pcm = new Float32Array(Math.round((t + 1.4) * rate));
  let phase = 0, buzz = 0;
  for (let i = 0; i < pcm.length; i++) {
    const seconds = i / rate;
    phase += 2 * Math.PI * (375 + 160 * Math.sin(seconds * 3) + 77 * Math.sin(seconds * 13.78)) / rate;
    buzz += 2 * Math.PI * (957 + 131 * Math.sin(seconds * 34.2)) / rate;
    const amp = 0.23 + 0.77 * (0.5 + 0.5 * Math.sin(seconds * 23 + Math.sin(seconds * 1.8))) ** 2;
    pcm[i] = amp * (0.31 * Math.sin(phase) + 0.28 * Math.sin(buzz) +
      0.18 * Math.sin(3 * phase) + 0.115 * Math.sin(5 * phase));
  }
  const restart = cycle === 3 ? 41 : 40;
  const accents = [];
  for (let i = 0; i < times.length; i++) {
    if (i >= 32 && i < restart) continue;
    const time = times[i];
    const delta = (times[i + 1] ?? time + 60 / bpm) - time;
    const snare = i % cycle === cycle - 1;
    accents.push({ time, snare, primary: i % cycle === 0 });
    strike(pcm, snare ? 'snare' : 'kick', time, snare ? 0.68 : 0.63);
    strike(pcm, 'hat', time, 0.16);
    if (triplets) {
      if (i % 3 === 1) strike(pcm, 'hat', time + delta / 3, 0.21);
      strike(pcm, 'hat', time + delta * 2 / 3, 0.23);
    } else strike(pcm, 'hat', time + delta / 2, 0.19);
  }
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.tanh(pcm[i] * 1.5);
  return { pcm, accents, start: times[0], stop: times[32], resume: times[restart] };
}

for (const [bpm, triplets, cycle] of [[78, true, 2], [159, false, 2], [109, false, 3]]) {
  test('follow ' + bpm + ' BPM through drift, edits and loud breaks', () => {
    const { pcm, accents, start, stop, resume } = movingPulse(bpm, triplets, cycle);
    const track = analyze(pcm, rate);
    const { hits, map } = arrange(track, track.grid, 0.6);
    assert.ok(Math.abs(track.grid.bpm - bpm) < 1);
    assert.equal(map.division, triplets ? 3 : 4);
    assert.ok(map.points && map.points.length === map.count * 4 + 1);
    for (let i = 1; i < map.points.length; i++) assert.ok(map.points[i] > map.points[i - 1]);
    for (let bar = 0; bar < map.count; bar++) {
      const t = beatAt(map, bar * 4);
      assert.equal(barAt(t, map), bar);
      assert.equal(stepAt(t, map, bar), 0);
      const end = beatAt(map, bar * 4 + 4) - 0.0001;
      assert.equal(barAt(end, map), bar);
      assert.equal(stepAt(end, map, bar), 4 * map.division - 1);
    }
    const snares = hits.filter(h => h.instrument === 'snare');
    const kicks = hits.filter(h => h.instrument === 'kick' && h.step % map.division === 0);
    let expected = 0, aligned = 0;
    for (const { time, primary, snare } of accents) {
      const i = map.points.findIndex(t => Math.abs(t - time) < 0.023);
      assert.ok(i >= 0, 'lost beat near ' + time);
      if (primary) {
        expected++;
        if (kicks.some(h => Math.abs(h.frame / rate - time) < 0.032)) aligned++;
      }
      if (snare) {
        assert.ok(!snares.some(h => Math.abs(h.frame / rate - time) < 0.085), 'doubled snare at ' + time);
      }
    }
    assert.ok(aligned >= expected * 0.9, 'only ' + aligned + ' of ' + expected + ' kick accents landed');
    assert.ok(snares.filter(h => h.role === 'answer').length >= 8);
    assert.ok(hits.every(h => h.step >= 0 && h.step < 4 * map.division));
    assert.ok(hits.every(h => h.frame / rate >= start - 0.04));
    assert.ok(!hits.some(h => h.frame / rate > stop + 0.05 && h.frame / rate < resume - 0.05));

    const { bpm: tempo, anchor, halfTime } = track.grid;
    const settings = { bpm: tempo, anchor: anchor + 0.01, halfTime, triplets };
    const nudged = adjustTiming(track.grid, settings, 0.01);
    const shifted = arrange(track, nudged, 0.6);
    assert.deepEqual(shifted.map.points, map.points.map(t => t + 0.01));
    assert.deepEqual(shifted.hits, hits.map(h => ({ ...h, frame: h.frame + 441 })));
    assert.equal(adjustTiming(track.grid, settings, null).points, undefined);
    assert.equal(adjustTiming(track.grid, { ...settings, bpm: tempo / 2 }, 0).points, undefined);
    assert.equal(adjustTiming(track.grid, { ...settings, anchor }, 0), track.grid);
  });
}

test('a short hot peak is contained on the drum layer and export repeats the exact envelope', () => {
  const left = Float32Array.from({ length: 2 * rate + 41 }, (_, i) => 0.63 * Math.sin(i * 0.018));
  const right = left.map((v, i) => 0.27 * Math.cos(i * 0.013) - v);
  const source = [left, right];
  const original = source.map(x => x.slice());
  const raw = left.map((_, i) => 0.065 * Math.sin(i * 0.047));
  raw[rate] = -3.6;
  raw[rate + 150] = 4.4;
  raw[raw.length - 1] = -3;
  const preview = raw.slice();
  const previous = headroom(measurePeaks(source, raw), 0.75);
  const { peaks, envelope } = prepareMix(source, preview, rate);
  assert.ok(headroom(peaks, 0.75) > 1.6 * previous);
  assert.ok(Math.abs(preview[rate]) < 1.5 && preview[100] === raw[100]);
  assert.deepEqual(source, original);
  const exported = raw.slice();
  applyEnvelope(exported, envelope);
  assert.deepEqual(exported, preview);
  for (const v of [0, 0.35, 0.75, 0.85, 1]) {
    const gain = headroom(peaks, v);
    for (const channel of source) {
      for (let i = 0; i < preview.length; i++) {
        const d = drumGain(v) * preview[i];
        assert.ok(gain * Math.max(Math.abs(d), Math.abs(channel[i] + d)) <= 0.978001);
      }
    }
  }
  const silent = new Float32Array(left.length);
  const muted = prepareMix(source, silent, rate);
  assert.equal(muted.envelope, undefined);
  assert.equal(headroom(muted.peaks, 1), 1);
});
