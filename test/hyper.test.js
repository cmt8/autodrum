import test from 'node:test';
import assert from 'node:assert/strict';
import { tracePulse } from '../docs/src/pulse.js';
import { phraseClock } from '../docs/src/phrasing.js';
import { analyzeHarmony } from '../docs/src/harmony.js';
import { arrange, beatAt, DEFAULT_MIX } from '../docs/src/groove.js';
import { playbackHits } from '../docs/src/resample.js';
import { rate } from './fixtures.js';

const hyper = { ...DEFAULT_MIX, style: 'hyper' };

// Drive the tracker with controlled band envelopes. Give it the same
// initial fast clock for a busy eighth-note line and a genuine fast beat.
function accents(mode, tripletGuess = false) {
  const fps = 200, beat = mode === 'pluck' ? 0.75 : 0.32;
  const duration = 0.12 + beat * 72, n = Math.ceil(fps * duration);
  const sub = new Float32Array(n), shimmer = new Float32Array(n);
  const bands = [new Float32Array(n), new Float32Array(n)], events = [];
  const pitched = mode === 'pluck';
  for (let i = 0; i < 72; i++) {
    const time = 0.12 + i * beat, j = Math.round(fps * time);
    const kick = !pitched && (i % 4 === 0 || (mode === 'fast' && i % 4 === 3));
    const snare = !pitched && (mode === 'fast' ? i % 2 === 1 : i % 4 === 2);
    const low = pitched ? i % 4 === 2 : kick;
    if (kick) sub.fill(0.45, j, j + 16);
    shimmer.fill(pitched ? 0.05 : snare ? 0.24 : 0.072, j, j + 6);
    if (low) bands[0].fill(0.41, j, j + 22);
    bands[1].fill(low ? 0.47 : 0.12, j, j + 14);
    events.push({ time, strength: pitched ? 1.5 : kick || snare ? 1.63 : 0.96,
      hat: pitched ? 0 : 0.44, kick: kick ? 0.87 : 0,
      snare: snare ? 0.85 : pitched ? 0.35 : 0, bassNote: 0, rms: 0.1 });
  }
  const seed = { bpm: (tripletGuess ? 40 : 60) / beat, anchor: 0.12,
    confidence: tripletGuess ? 0.32 : 0.88, halfTime: false };
  const grid = tracePulse({ fps, level: 0.46, bands, sub, shimmer, duration, grid: seed, events, pitched });
  return { grid, events, duration, sampleRate: rate, length: Math.round(rate * duration),
    energy: new Float32Array(Math.ceil(20 * duration)).fill(1), level: 0.1 };
}

test('strong eighths fold only when both the kicks and the backbeats support the slower pulse', () => {
  const slow = accents('slow'), fast = accents('fast');
  assert.equal(slow.grid.bpm, 93.75);
  assert.equal(fast.grid.bpm, 187.5);
  const regrouped = accents('slow', true);
  assert.equal(regrouped.grid.bpm, slow.grid.bpm);
  assert.ok(Math.abs(regrouped.grid.anchor - slow.grid.anchor) < 0.01);
  for (const track of [slow, fast]) {
    assert.ok(Math.abs(track.grid.anchor - 0.12) < 0.001);
    for (let percent = 105; percent <= 150; percent += 5) {
      const speed = percent / 100;
      const { map, hits } = arrange(track, track.grid, 0.6, { ...hyper, speed });
      const kicks = playbackHits(hits, speed).filter(h => h.instrument === 'kick');
      for (let bar = 0; bar < map.count; bar++) {
        const expected = (0.12 + bar * 240 / track.grid.bpm) * rate / speed;
        assert.ok(kicks.some(h => h.bar === bar && h.step === 0 && Math.abs(h.frame - expected) < 2),
          'a pickup crowded out beat one at ' + speed + '× in bar ' + bar);
      }
    }
  }
});

test('regular plucks leave room for a backbeat and the low accent decides beat one', () => {
  const track = accents('pluck');
  assert.ok(track.grid.tonal);
  assert.ok(Math.abs(track.grid.anchor - 1.62) < 0.015);
  const { hits, map } = arrange(track, track.grid, 0.6, hyper);
  const snares = hits.filter(h => h.role === 'backbeat');
  assert.equal(snares.length, 36);
  assert.ok(!hits.some(h => h.role === 'chop'));
  for (const s of snares) {
    assert.ok(Math.abs(s.frame / rate - beatAt(map, s.bar * 4 + s.step / map.division)) < 1 / rate);
  }
});

function changes(times) {
  const duration = times.at(-1) + 12;
  const fps = 20, size = Math.ceil(fps * duration);
  const pitch = new Float32Array(size), strength = new Float32Array(size), energy = new Float32Array(size);
  for (const [i, t] of times.entries()) {
    const frame = Math.round(t * fps);
    pitch.fill((5 * i + 1) % 12, frame);
    strength.fill(0.72, frame);
    energy.fill(0.88, frame);
  }
  const harmony = { pitch, strength, fps };
  const grid = phraseClock(harmony, energy, duration);
  return { grid, energy, duration, harmony, events: [], sampleRate: rate, length: Math.round(rate * duration), level: 0.2 };
}

test('a sustained harmonic rhythm supports a light pulse that stops before a held ending', () => {
  for (const period of [1.7, 2.6, 3.8]) {
    const times = Array.from({ length: 13 }, (_, i) => 0.6 + period * i + 0.041 * Math.sin(i));
    const track = changes(times);
    assert.ok(track.grid.phrased);
    assert.ok(Math.abs(240 / track.grid.bpm - period) < 0.01);
    assert.equal(track.grid.anchor, 0.6);
    // This isolated transient must not move the bar or restart the pattern.
    track.events.push({ time: times.at(-1) + period + 0.05, kick: 1, snare: 0, hat: 0, strength: 2 });
    const { hits, map } = arrange(track, track.grid, 0.6, { ...hyper, speed: 1.5 });
    const kicks = hits.filter(h => h.instrument === 'kick' && h.step === 0);
    assert.equal(kicks.length, times.length);
    for (const [i, h] of kicks.entries()) assert.ok(Math.abs(h.frame / rate - times[i]) < 0.075);
    assert.ok(!hits.some(h => h.role === 'roll' || h.role === 'chop'));
    assert.ok(hits.at(-1).frame / rate < track.grid.anchor + times.length * map.bar - 0.04);
  }
});

test('short, static and irregular pitch changes cannot establish a reliable bar', () => {
  for (const times of [[1], [0, 3, 6, 9, 12], [0.2, 1.3, 4.3, 5.6, 9.5, 12, 13.7, 15, 17, 21.3, 22.3, 25.7]]) {
    assert.equal(changes(times).grid, null);
  }
});

test('tonal bass waits for a sustained low note and ignores a louder changing melody', () => {
  const duration = 16, pcm = new Float32Array(duration * rate);
  const hz = 98 * 2 ** (0.19 / 12);
  for (let i = 0; i < pcm.length; i++) {
    const t = i / rate;
    const high = 390 + (Math.floor(t * 4) % 5) * 57;
    pcm[i] = 0.44 * Math.sin(2 * Math.PI * high * t);
    if (t >= 3) pcm[i] += 0.21 * Math.sin(2 * Math.PI * hz * t);
  }
  const harmony = analyzeHarmony(pcm, rate, 0.38);
  const grid = { tonal: true, anchor: 0, bpm: 80, beatsPerBar: 4 };
  const track = { sampleRate: rate, duration, length: pcm.length, level: 0.38, events: [], grid,
    harmony, energy: new Float32Array(20 * duration).fill(1) };
  for (const speed of [1.05, 1.2, 1.5]) {
    const takes = new Set();
    for (let take = 0; take < 8; take++) {
      const { loop } = arrange(track, grid, 0.6, { ...hyper, speed, take });
      takes.add(loop.notes.map(n => n.frame).join(','));
      assert.equal(loop.notes[0].frame, 3 * rate);
      for (const n of loop.notes) {
        const diff = Math.log2(n.hz / (hz * speed));
        assert.ok(Math.abs(diff - Math.round(diff)) * 12 < 0.1);
        assert.equal(n.slide, false);
        assert.equal(n.curve, null);
      }
    }
    assert.equal(takes.size, 8);
  }
});
