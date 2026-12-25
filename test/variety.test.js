import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../docs/src/analysis.js';
import { arrange, beatAt } from '../docs/src/groove.js';
import { rate, strike, pulseTrain } from './fixtures.js';

function rhythm(times, end, play) {
  const pcm = new Float32Array(Math.round(end * rate));
  for (const [i, t] of times.entries()) play(pcm, t, (times[i + 1] ?? end) - t, i);
  return pcm;
}

function checkBeats(map, times, margin = 0.035) {
  const points = Array.from({ length: map.count * map.beats + 1 }, (_, i) => beatAt(map, i));
  for (const t of times) {
    assert.ok(points.some(p => Math.abs(p - t) < margin), 'lost the pulse at ' + t);
  }
}

test('a sudden change in tempo holds the beat before and after the cut', () => {
  const times = [];
  let end = 0.107;
  for (let i = 0; i < 36; i++) {
    times.push(end);
    end += 60 / (i < 16 ? 124 : 147);
  }
  const pcm = rhythm(times, end, (x, t, span, i) => {
    strike(x, i % 2 ? 'snare' : 'kick', t, 0.65);
    strike(x, 'hat', t, 0.15);
    strike(x, 'hat', t + span / 2, 0.28);
  });
  const track = analyze(pcm, rate);
  const { map, hits } = arrange(track, track.grid, 0.6);
  assert.ok(map.points);
  checkBeats(map, times);
  for (let i = 0; i < times.length; i += 4) {
    assert.ok(hits.some(h => h.instrument === 'kick' && Math.abs(h.frame / rate - times[i]) < 0.035));
  }
});

test('fast sparse beats and slow shuffles retain their pulse', () => {
  const fast = analyze(pulseTrain({ bpm: 182, offset: 0.107, hats: false, bars: 9 }), rate);
  assert.ok(Math.abs(fast.grid.bpm - 182) < 0.25);
  const beat = 60 / 76.4;
  const times = Array.from({ length: 36 }, (_, i) => 0.107 + i * beat);
  const shuffle = rhythm(times, times.at(-1) + beat, (x, t, span, i) => {
    strike(x, i % 2 ? 'snare' : 'kick', t, 0.65);
    strike(x, 'hat', t, 0.15);
    strike(x, 'hat', t + span / 3, 0.23);
    strike(x, 'hat', t + 2 * span / 3, 0.28);
  });
  const track = analyze(shuffle, rate);
  const { map } = arrange(track, track.grid, 0.6);
  assert.ok(Math.abs(track.grid.bpm - 76.4) < 0.25);
  assert.equal(map.beats, 4);
  assert.equal(map.division, 3);
  checkBeats(map, times);
});

test('a kick and snare recurring every third beat select three beats with straight subdivisions', () => {
  for (const bpm of [65, 124, 182]) {
    const beat = 60 / bpm;
    const times = Array.from({ length: 36 }, (_, i) => 0.107 + i * beat);
    const pcm = rhythm(times, times.at(-1) + beat, (x, t, span, i) => {
      if (i % 3 === 0) strike(x, 'kick', t, 0.65);
      if (i % 3 === 2) strike(x, 'snare', t, 0.67);
      strike(x, 'hat', t, 0.15);
      strike(x, 'hat', t + span / 2, 0.28);
    });
    const track = analyze(pcm, rate);
    const { map, hits } = arrange(track, track.grid, 0.6);
    assert.ok(Math.abs(track.grid.bpm - bpm) < 0.25);
    assert.equal(map.beats, 3);
    assert.equal(map.division, 4);
    for (let i = 0; i < times.length; i += 3) {
      assert.ok(Math.abs(beatAt(map, i) - times[i]) < 0.025);
      assert.ok(hits.some(h => h.instrument === 'kick' && Math.abs(h.frame / rate - times[i]) < 0.03));
      assert.ok(!hits.some(h => h.instrument === 'snare' && Math.abs(h.frame / rate - times[i + 2]) < 0.075));
    }
  }
});

// No kit samples. A slowly modulated sustained sound surrounds the notes,
// so silence detection alone cannot locate the beginning and end of a part.
function plucks(meter) {
  const attacks = [];
  let cursor = 2.321;
  for (let i = 0; i < 72; i++) {
    attacks.push(cursor);
    cursor += 0.4 * (1 + 0.055 * Math.sin(i * 0.39) + 0.0176 * Math.sin(i * 1.375));
  }
  const pcm = new Float32Array(Math.ceil((cursor + 2) * rate));
  for (let i = 0; i < pcm.length; i++) {
    const t = i / rate;
    pcm[i] = 0.1 * (Math.sin(1370 * t + 3 * Math.sin(2.8 * t)) +
      0.55 * Math.sin(2364 * t + 10 * Math.sin(5 * t)) + 0.25 * Math.sin(5010 * t));
  }
  for (const [i, time] of attacks.entries()) {
    const accent = i % (2 * meter) === 0;
    const frequency = (accent ? 172 : 390 + 84 * (i % 3)) + 28 * Math.sin(2.4 * i);
    for (let j = 0; j < 1.2 * rate; j++) {
      const t = j / rate, w = 2 * Math.PI * frequency * t;
      const amp = (1 - Math.exp(-t / 0.014)) * Math.exp(-5 * t) * (accent ? 0.096 : 0.055);
      pcm[Math.round(rate * time) + j] += amp * (Math.sin(w) + 0.4 * Math.sin(2 * w) + 0.2 * Math.sin(3 * w));
    }
  }
  return { attacks, pcm };
}

for (const meter of [3, 4]) {
  test('follows plucked notes without a drum track in ' + meter + '/4', () => {
    const { pcm, attacks } = plucks(meter);
    const track = analyze(pcm, rate);
    assert.ok(track.grid.tonal);
    assert.equal(track.grid.beatsPerBar, meter);
    assert.ok(Math.abs(track.grid.bpm - 75) < 3);
    const pulse = [...track.grid.points, ...track.grid.upbeats];
    for (const t of attacks) assert.ok(pulse.some(p => Math.abs(p - t) < 0.035));
    for (const style of ['adaptive', 'hyperpop']) {
      const { hits } = arrange(track, track.grid, 0.6, { style, poly: 3 });
      assert.ok(hits.some(h => h.instrument === 'snare'));
      assert.ok(hits.some(h => h.instrument === 'kick'));
      assert.ok(hits[0].frame / rate >= attacks[0] - 0.05);
      assert.ok(hits.at(-1).frame / rate <= attacks.at(-1) + 0.4);
    }
  });
}

test('fast distorted subdivisions do not drag the clock onto the pickup before the kick', () => {
  const times = [];
  let end = 0.107;
  for (let i = 0; i < 36; i++) {
    times.push(end);
    end += 60 / 163 * (1 + 0.03 * Math.sin(i * 0.31) + 0.035 * Math.sin(i * 0.14));
  }
  const pcm = rhythm(times, end, (x, t, span, i) => {
    strike(x, 'kick', t, 0.65);
    strike(x, 'kick', t + span * 0.75, 0.38);
    if (i % 2) strike(x, 'snare', t, 0.67);
    for (const [j, level] of [0.15, 0.19, 0.28, 0.18].entries()) strike(x, 'hat', t + span * j / 4, level);
  });
  let f = 0, g = 0;
  for (let i = 0; i < pcm.length; i++) {
    const t = i / rate;
    f += 2 * Math.PI * (260 + 110 * Math.sin(5.03 * t) + 60 * Math.sin(14.31 * t)) / rate;
    g += 2 * Math.PI * (660 + 120 * Math.sin(8.67 * t) + 56 * Math.sin(2.6 * t)) / rate;
    const amplitude = 0.48 + 0.5 * Math.sin(11.7 * t + Math.sin(22 * t) + Math.sin(3.7 * t));
    const noise = Math.sin(f) + 0.62 * Math.cos(g) + 0.43 * Math.sin(4 * f) +
      0.12 * Math.sin(8 * f) + 0.06 * Math.sin(9 * g);
    pcm[i] = Math.tanh(3.6 * (pcm[i] + 0.46 * (0.3 + 0.7 * amplitude) * noise));
  }
  const track = analyze(pcm, rate);
  const { map } = arrange(track, track.grid, 0.6);
  checkBeats(map, times);
});
