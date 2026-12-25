import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../docs/src/analysis.js';
import { arrange, layout, DEFAULT_MIX } from '../docs/src/groove.js';
import { drumGain, renderDrums, measurePeaks, headroom, encodeWav } from '../docs/src/render.js';
import { rate, kit, pulseTrain, strike } from './fixtures.js';

const rms = samples => Math.sqrt(samples.reduce((sum, s) => sum + s * s, 0) / samples.length);
const db = ratio => 20 * Math.log10(ratio);
const near = (actual, expected, maxError) => assert.ok(Math.abs(actual - expected) <= maxError,
  'got ' + actual + ', expected ' + expected + ' ± ' + maxError);

function processTrack(x, intensity = DEFAULT_MIX.intensity) {
  const track = analyze(x, rate);
  const pattern = arrange(track, track.grid, intensity);
  const samples = renderDrums(x.length, kit, pattern.hits);
  return { track, samples, ...pattern };
}

test('beat detection handles fractional tempos, pickups and syncopation without long-term drift', () => {
  for (const [bpm, offset, bars] of [[75, 0.233, 8], [98.4, 0.173, 16], [117.84, 0.128, 50], [174, 0.09, 8]]) {
    const track = analyze(pulseTrain({ bpm, offset, bars, syncopated:true }), rate);
    near(track.grid.bpm, bpm, 0.1);
    const map = layout(track.duration, track.grid);
    near(map.start, offset, 0.018);
    near(map.start + bars * map.bar, track.duration, 0.022);
    assert.ok(track.grid.confidence > 0.55);
  }
});

test('half-time is inferred from the snare accents at slow and fast tempos', () => {
  for (const bpm of [74, 97, 120, 145, 173]) {
    const { track, hits } = processTrack(pulseTrain({ bpm, half:true, bars:10 }));
    near(track.grid.bpm, bpm, 0.12);
    assert.ok(track.grid.halfTime);
    assert.equal(hits.filter(h => h.role === 'backbeat').length, 0);
    assert.ok(hits.some(h => h.role === 'answer'));
  }
});

test('existing strong snares get space, weak snares align, gaps get full hits', () => {
  const bpm = 112, delay = 0.014;
  const { hits } = processTrack(pulseTrain({
    bpm, snareDelay:delay,
    snare: i => i % 8 === 1 ? 0.71 : i % 8 === 3 ? 0.12 : i % 8 === 5 ? 0.045 : 0
  }));
  const snares = hits.filter(h => h.instrument === 'snare');
  for (let i = 0; i < 32; i += 8) {
    const matching = n => snares.filter(h => Math.abs(h.frame / rate - (i + n) * 60 / bpm) < 0.09);
    assert.equal(matching(1).length, 0);
    const weak = matching(3), missing = matching(7);
    assert.equal(weak.length, 1);
    assert.equal(missing.length, 1);
    assert.ok(weak[0].support && !missing[0].support);
    assert.ok(weak[0].gain < missing[0].gain);
    near(weak[0].frame / rate, (i + 3) * 60 / bpm + delay, 0.008);
    near(missing[0].frame / rate, (i + 7) * 60 / bpm, 0.01);
  }
});

test('a busy recording gets audible answers, without doubling snares or low bass tails', () => {
  const x = pulseTrain({ bpm:125, syncopated:true, bars:12 });
  const { hits, samples, map } = processTrack(x);
  const difference = db(rms(samples) * drumGain(DEFAULT_MIX.volume) / rms(x));
  assert.ok(difference > -13 && difference < -3, 'added drums at ' + difference + ' dB');
  assert.equal(hits.filter(h => h.role === 'backbeat').length, 0);
  for (let i = 0; i < map.count; i++) {
    const bar = hits.filter(h => h.bar === i);
    assert.ok(bar.some(h => h.role === 'answer'));
    const one = bar.find(h => h.step === 0 && h.instrument === 'kick');
    assert.equal(one.role, 'attack');
    const solo = renderDrums(rate, kit, [{ ...one, frame:0 }]);
    assert.equal(rms(solo.subarray(Math.round(rate * 0.1))), 0);
    near(one.frame / rate, i * map.bar, 0.02);
  }
});

test('a missing kick on one gets the full drum even if hats occupy every sixteenth', () => {
  const x = pulseTrain({ bpm:120, kick:false });
  for (let i = 0; i < 32; i++) {
    if (i % 4 === 2 || (i % 4 === 0 && i !== 8)) strike(x, 'kick', i * 0.5, 0.73);
    strike(x, 'hat', i * 0.5 + 0.125, 0.18);
    strike(x, 'hat', i * 0.5 + 0.375, 0.21);
  }
  const { hits } = processTrack(x);
  const replacement = hits.find(h => h.instrument === 'kick' && Math.abs(h.frame / rate - 4) < 0.016);
  assert.ok(replacement);
  assert.equal(replacement.role, 'downbeat');
  assert.equal(replacement.support, false);
  assert.ok(replacement.gain > 0.11);
});

test('dynamics follow the source level, with no hits during silence or a trailing decay', () => {
  const x = pulseTrain({ bars:10 });
  for (let i = 0; i < x.length; i++) {
    const t = i / rate;
    if (t < 2 || (t >= 6 && t < 10) || t >= 16) x[i] = 0;
    else if (t >= 10 && t < 12) x[i] *= 0.23;
  }
  const { hits } = processTrack(x);
  const between = (a, b) => hits.filter(h => h.frame / rate >= a && h.frame / rate < b);
  assert.equal(between(0, 1.8).length, 0);
  assert.equal(between(6.1, 9.97).length, 0);
  assert.equal(between(16.4, 20).length, 0);
  assert.ok(between(10,12).length);
  // A supporting hit can land a few milliseconds before the nominal bar.
  const barLevel = bar => Math.max(...hits.filter(h => h.bar === bar).map(h => h.gain));
  assert.ok(barLevel(5) < 0.62 * barLevel(6));
  const quiet = x.map(v => v * 0.1);
  const a = processTrack(x).samples, b = processTrack(quiet).samples;
  near(db(rms(b) / rms(a)), -20, 0.3);
});

test('the intensity slider changes density and a muted voice contributes zero frames', () => {
  const x = pulseTrain({ snare: () => 0, hats:false });
  const track = analyze(x, rate);
  const sparse = arrange(track, track.grid, 0).hits;
  const full = arrange(track, track.grid, 1).hits;
  assert.ok(sparse.length > 0 && sparse.every(h => h.instrument === 'snare'));
  assert.ok(full.length > sparse.length * 2);
  assert.deepEqual(full, arrange(track, track.grid, 1).hits);
  assert.equal(rms(renderDrums(x.length, kit, sparse, ['snare'])), 0);
  assert.ok(rms(renderDrums(x.length, kit, full, ['snare'])) > 0);
});

test('swing and a manual grid survive when the downbeat is absent', () => {
  const grid = { bpm:120, anchor:0.06, halfTime:false };
  const events = Array.from({length:16}, (_,i) => ({
    time:0.06 + i * 0.5 + 1/3, strength:1.4, kick:0, snare:0, hat:0
  }));
  const track = { duration:8.06, events, level:0.12, energy:new Float32Array(162).fill(0.9), sampleRate:rate };
  const { hits } = arrange(track, grid, 0.6);
  near(hits.find(h => h.role === 'downbeat').frame / rate, 0.06, 1/rate);
  near(hits.find(h => h.step === 2 && h.instrument === 'hat').frame / rate, 0.06 + 1/3, 1/rate);
});

test('the mix and stem share a sample clock, volume curve and peak protection', () => {
  const x = pulseTrain({ bpm:128, bars:3, hats:false, snare:()=>0 });
  const source = [x, x.map(v => -0.91 * v)];
  const { samples } = processTrack(x);
  const peaks = measurePeaks(source, samples);
  near(db(drumGain(1) / drumGain(0.75)), 5, 0.02);
  for (const volume of [0, 0.25, 0.75, 1]) {
    const gain = headroom(peaks, volume);
    const mix = new Int16Array(encodeWav(source, samples, rate, volume, gain, false), 44);
    const stem = new Int16Array(encodeWav(source, samples, rate, volume, gain, true), 44);
    assert.equal(mix.length, 2 * stem.length);
    assert.equal(stem.length, x.length);
    let peak = 0, error = 0;
    for (let i = 0; i < stem.length; i++) {
      peak = Math.max(peak, Math.abs(stem[i]), Math.abs(mix[i*2]), Math.abs(mix[i*2+1]));
      for (let ch = 0; ch < 2; ch++) {
        error = Math.max(error, Math.abs(mix[i*2+ch] - stem[i] - source[ch][i] * 32767 * gain));
      }
    }
    assert.ok(error < 1.01);
    assert.ok(peak <= 32050);
    assert.equal(rms(stem) > 0, volume > 0);
  }
});

test('short, empty and silent recordings fail before generation', () => {
  assert.throws(() => analyze(new Float32Array(100),rate), /two seconds/);
  assert.throws(() => analyze(new Float32Array(4 * rate),rate), /silent/);
});
