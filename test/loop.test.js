import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeHarmony } from '../docs/src/harmony.js';
import { noteName } from '../docs/src/loop.js';
import { renderBass } from '../docs/src/loop-audio.js';
import { arrange, DEFAULT_MIX, stepPosition } from '../docs/src/groove.js';
import { encodeWav, headroom, prepareMix, remixPeaks } from '../docs/src/render.js';
import { rate, strike } from './fixtures.js';

const hyper = { ...DEFAULT_MIX, style: 'hyperloop' };
const distance = (a, b) => Math.abs(((a - b + 66) % 12) - 6);
const pitch = hz => 69 + 12 * Math.log2(hz / 440);

function trackOf(beats = 4, triplets = false, bars = 16) {
  const points = Float64Array.from({ length: bars * beats + 1 },
    (_, i) => 0.18 + i * 0.55 + 0.036 * Math.sin(1.5 * i));
  const duration = points.at(-1) + 0.1;
  const size = Math.ceil(20 * duration);
  const pitches = Float32Array.from({ length: size }, (_, i) => (i % 64 < 32 ? 9 : 5) + 0.23);
  return {
    duration, sampleRate: rate, length: Math.round(duration * rate),
    grid: { bpm: 109, anchor: points[0], points, beatsPerBar: beats, triplets },
    energy: new Float32Array(size).fill(1), level: 0.2, events: [],
    harmony: { pitch: pitches, strength: new Float32Array(size).fill(0.95), fps: 20 }
  };
}

test('low register tracking follows tuning and pitch changes through louder kicks', () => {
  const detune = 0.31;
  const hz = [55, 98, 41.203, 130.813];
  const pcm = new Float32Array(rate * hz.length);
  for (let i = 0; i < pcm.length; i++) {
    const t = i / rate;
    const p = 2 * Math.PI * t * hz[Math.floor(t)] * 2 ** (detune / 12);
    pcm[i] = 0.17 * Math.sin(p) + 0.10 * Math.sin(2 * p) + 0.12 * Math.sin(3 * p);
  }
  for (let i = 0; i < hz.length; i += 0.5) strike(pcm, 'kick', i, 0.77);
  const guide = analyzeHarmony(pcm, rate, 0.22);
  assert.ok(Math.abs(guide.tuning - detune) < 0.06);
  assert.equal(guide.pitch.length, hz.length * guide.fps);
  for (let i = 0; i < hz.length; i++) {
    for (const fraction of [0.25, 0.5, 0.75]) {
      const at = Math.round((i + fraction) * guide.fps);
      const error = distance(guide.pitch[at], pitch(hz[i]) + detune);
      assert.ok(error < 0.15, 'pitch error ' + error + ' semitones at ' + hz[i] + ' Hz');
      assert.ok(guide.strength[at] > 0.5);
    }
  }
  assert.equal(noteName(55), 'A1');
  assert.equal(noteName(130.813), 'C3');
});

test('Hyperloop follows the moving grid and transposes the bass at every available speed', () => {
  for (const beats of [3, 4]) for (const triplets of [false, true]) {
    const track = trackOf(beats, triplets);
    assert.equal(arrange(track, track.grid, 0.6).loop, null);
    for (let percent = 105; percent <= 150; percent += 5) {
      const speed = percent / 100;
      const { map, loop } = arrange(track, track.grid, 0.6, { ...hyper, speed, poly: 5 });
      assert.ok(loop.notes.some(n => n.slide && n.from !== n.hz));
      assert.ok(loop.notes.some(n => n.upper));
      assert.ok(loop.notes.some(n => n.curve && distance(pitch(n.to),pitch(n.hz)) > 2));
      for (const n of loop.notes) {
        const t = n.frame / rate;
        assert.ok(n.hz >= 36 && n.hz < 144);
        assert.ok(Math.abs(stepPosition(t + 0.00002, map, n.bar) - n.step) < 0.001);
        const guide = track.harmony.pitch[Math.round((t + Math.min(0.082, 0.42 * (n.end / rate - t))) * 20)];
        assert.ok(distance(pitch(n.hz / speed), guide) < 0.001);
        assert.ok(n.gain > 0 && Number.isFinite(n.to));
      }
    }
  }
});

test('eight repeatable takes vary only the bass part, leaving the Hyperpop kit in place', () => {
  const track = trackOf();
  const create = take => arrange(track, track.grid, 0.6, { ...hyper, take });
  const original = create(0);
  const pop = arrange(track, track.grid, 0.6, { ...hyper, style: 'hyperpop' });
  assert.equal(pop.loop, null);
  assert.deepEqual(pop.hits, original.hits);
  assert.deepEqual(pop.map, original.map);
  const rhythms = new Set();
  for (let take = 0; take < 8; take++) {
    const { loop, hits } = create(take);
    rhythms.add(loop.notes.map(n => n.frame).join(','));
    assert.ok(!('edits' in loop));
    assert.deepEqual(hits, original.hits);
    assert.deepEqual(create(take).loop, loop);
    for (const section of ['Drop','Bounce','Build','Glide','Fill']) assert.ok(loop.sections.includes(section));
  }
  assert.equal(rhythms.size, 8);
});

test('nudge shifts the entire bassline once, and every note respects active spans', () => {
  for (const beats of [3, 4]) for (const triplets of [false, true]) {
    const track = trackOf(beats, triplets);
    const grid = { ...track.grid, spans: [[0.5, 6.9], [8.4, 12.1], [12.15, track.duration - 0.12]] };
    const create = nudge => arrange(track, { ...grid, anchor: grid.anchor + nudge, nudge }, 0.85,
      { ...hyper, speed: 1.5 }).loop;
    const normal = create(0), shifted = create(0.08);
    assert.ok(normal.notes.length > 6);
    assert.equal(normal.notes.length, shifted.notes.length);
    for (const [i, e] of normal.notes.entries()) {
      assert.ok(e.frame >= (normal.notes[i-1]?.end || 0));
      assert.ok(e.end <= track.length && e.end > e.frame);
      assert.ok(grid.spans.some(([lo, hi]) => e.frame >= Math.round(lo * rate) && e.end <= Math.round(hi * rate)));
      assert.equal(shifted.notes[i].frame - e.frame, Math.round(0.08 * rate));
      assert.equal(shifted.notes[i].end - e.end, Math.round(0.08 * rate));
    }
    track.energy.fill(0);
    assert.equal(create(0).notes.length, 0);
  }
});

function tone(hz, n = rate, phase = 0) {
  return Float32Array.from({ length: n }, (_, i) => 0.78 * Math.sin(2 * Math.PI * hz * i / rate + phase));
}
const empty = { notes: [], pumps: [] };
const single = { frame: 0, end: rate, from: 55, hz: 55, to: 55, gain: 0.45, drive: 0.8, slide: false };
const energy = x => x.reduce((sum, v) => sum + v * v, 0) / x.length;

test('the fast modes never rewrite the recording, even with legacy Chaos options', () => {
  const track = trackOf(4, false, 4);
  const left = tone(55, Math.round(track.length / 1.2));
  const right = tone(125, left.length, Math.PI / 3);
  const original = [left, right];
  const before = original.map(x => x.slice());
  const clean = arrange(track, track.grid, 0.6, hyper);
  for (const chaos of [0, 0.74, 1]) {
    const legacy = arrange(track, track.grid, 0.6, { ...hyper, chaos });
    assert.deepEqual(legacy, clean);
    const bass = renderBass(original, rate, 1.2, legacy.loop, []);
    assert.ok(energy(bass) > 0.001);
    assert.deepEqual(original, before);
    const isolated = encodeWav(original, null, rate, 0.75, 1, 'bed', bass, 0.75);
    const samples = new Int16Array(isolated, 44);
    let error = 0;
    for (let i = 0; i < samples.length; i++) {
      error = Math.max(error, Math.abs(samples[i] - Math.round(before[i%2][i>>1]*32767)));
    }
    assert.equal(error, 0);
  }
});

test('synth attacks match the source phase, release cleanly and make space for each kick once', () => {
  const plan = { ...empty, notes: [single] };
  for (const phase of [0, Math.PI/2, Math.PI, -Math.PI/2]) {
    const left = tone(55, rate, phase);
    const dry = [left];
    const bass = renderBass(dry, rate, 1, plan, []);
    assert.ok(energy(bass) > 0.01);
    assert.deepEqual(left, tone(55, rate, phase));
    assert.ok(bass.reduce((sum, sample, i) => sum + sample * left[i], 0) > 0);
    assert.ok(Math.abs(bass[0]) < 1e-6 && Math.abs(bass.at(-1)) < 1e-5);
    const off = renderBass(dry, rate, 1, plan, [], ['bass']);
    assert.equal(energy(off), 0);
    assert.deepEqual(renderBass(dry, rate, 1, plan, []), bass);
    const frame = rate / 2;
    const kick = { frame, instrument: 'kick' };
    const once = renderBass(dry, rate, 1, plan, [kick]);
    const twice = renderBass(dry, rate, 1, { ...plan, pumps: [frame] }, [kick]);
    assert.deepEqual(twice, once);
    assert.ok(energy(once.subarray(frame, frame + 1000)) < 0.21 * energy(bass.subarray(frame, frame + 1000)));
    assert.deepEqual(renderBass(dry, rate, 1, plan, [kick], ['kick']), bass);
    assert.deepEqual(renderBass(dry, rate, 1, null, [kick]), null);
  }
});

test('all fader combinations protect master and solos and export aligned, additive PCM stems', () => {
  const dry = [tone(55), tone(124)];
  const bass = renderBass(dry, rate, 1, { ...empty, notes:[{ ...single, gain:1.82 }] }, []);
  const drums = tone(133).map(v => 1.15 * v);
  const { peaks } = prepareMix(dry, drums, rate);
  const bounds = remixPeaks(peaks, dry, drums, bass);
  for (const volume of [0,0.22,0.75,1]) for (const level of [0,0.15,0.82,1]) {
    const gain = headroom(bounds, volume, level);
    const read = part => new Int16Array(encodeWav(dry, drums, rate, volume, gain, part, bass, level),44);
    const master = read('mix'), drum = read('drums'), synth = read('bass'), song = read('bed');
    assert.equal(master.length, 2 * rate);
    assert.equal(drum.length, rate);
    assert.equal(synth.length, rate);
    let peak = 0, error = 0;
    for (let i = 0; i < master.length; i++) {
      const d = drum[i>>1], b = synth[i>>1];
      peak = Math.max(peak, Math.abs(master[i]), Math.abs(song[i]), Math.abs(d), Math.abs(b),
        Math.abs(dry[i%2][i>>1] * gain * 32767));
      error = Math.max(error, Math.abs(master[i] - song[i] - d - b));
    }
    assert.ok(peak <= Math.ceil(0.978 * 32767));
    assert.ok(error <= 2);
  }
});
