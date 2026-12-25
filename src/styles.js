// The cross rhythm has its own divisions. Calculate in beat coordinates,
// then interpolate on the tracked pulse instead of rounding to a 16th note.
export function crossRhythm({ map, bar, density, add, beat }) {
  const count = map.poly;
  for (let i = 0; i < count; i++) {
    const phase = i * map.beats / count;
    const left = Math.floor(phase);
    const time = beat(left) + (phase - left) * (beat(left + 1) - beat(left));
    const accent = i === 0 ? 1 : (i + bar) % 2 ? 0.82 : 0.92;
    const weight = (map.hyper ? 0.65 : 0.49) * map.polyLevel * (0.65 + 0.6 * density);
    const voice = i === 0 ? 'bell' : map.hyper && i % 2 === 1 ? 'zap' : 'rim';
    add('perc', i, time, weight * accent, 'cross', voice);
  }
}

// Double the resolution of the underlying groove. Each bar follows a
// repeatable phrase, with room for the track's own kicks and backbeats.
export function hyperpopBar({ map, bar, density, activity, slots, end, add, planned,
  protectedTimes, local, sampleRate }) {
  const { beats, speed } = map;
  const division = map.division * 2;
  const length = division * beats;
  const phrase = bar % 4;
  const fill = phrase === 3 || (phrase === 1 && density > 0.52);
  const time = step => {
    const i = step >> 1;
    if (step % 2 === 0) return slots[i].at;
    return (slots[i].at + (slots[i + 1]?.at ?? end)) / 2;
  };
  const covered = (kind, t, spacing) => planned.some(h =>
    h.instrument === kind && Math.abs(h.frame / sampleRate - t) < spacing * speed);

  // Keep the actual attack times of supporting hits. Only new subdivisions
  // use the finer grid, including the middle of a swung pair.
  for (const h of planned) {
    h.step *= 2;
    if (h.instrument === 'kick') {
      h.voice = h.role === 'attack' ? 'click' : 'drive';
      h.gain *= 1.06;
    } else {
      h.voice = h.role === 'answer' ? 'clap' : 'snap';
      h.gain *= 1.09;
    }
  }
  if (density < 0.07) return;

  // Broken kick patterns, including short double hits. If a bass transient
  // already occupies a slot use a short beater without a second bass tail.
  const pushKick = (step, weight) => {
    const slot = slots[step >> 1];
    const t = time(step);
    if (covered('kick', t, 0.084) || covered('snare', t, 0.048)) return;
    if (slot.snare > 0.65 || slot.clearance < 0.34) return;
    const occupied = slot.kick > 0.52;
    add('kick', step, t, weight * (occupied ? 0.64 : 1),
      occupied ? 'attack' : 'bounce', occupied ? 'click' : 'drive');
  };
  const up = 4; // Straight eighth or the late third of a triplet.
  if (density > 0.15) pushKick(division + (phrase === 1 ? 2 : up), 0.88);
  if (density > 0.32) pushKick(length - (fill ? up : 2), 0.77);
  if (density > 0.47 && (phrase !== 2 || activity > 0.9)) {
    pushKick(phrase === 2 ? 2 : division - 2, 0.72);
  }
  if (density > 0.71) {
    pushKick(division * 2 + 2, 0.68);
    if (beats === 4) pushKick(division * 3 - 2, 0.73);
  }
  if (density > 0.88) pushKick(length - 2, 0.64);

  // Use short pitched snare slices in open space at phrase boundaries.
  // Don't stutter into a strong original snare, even across a bar line.
  const guard = local.filter(e => e.snare >= 0.57).map(e => e.snareTime ?? e.time);
  if (protectedTimes) {
    let lo = 0, hi = protectedTimes.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (protectedTimes[mid] < slots[0].at - 0.15) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < protectedTimes.length && protectedTimes[i] < end + 0.15; i++) {
      guard.push(protectedTimes[i]);
    }
  }
  const chop = (step, weight, voice) => {
    const t = time(step);
    if (covered('snare', t, 0.033) || covered('kick', t, 0.021)) return;
    if (guard.some(p => Math.abs(t - p) < 0.076)) return;
    add('snare', step, t, weight, 'chop', voice);
  };
  if (density > 0.28) {
    const at = (phrase === 2 ? 0 : 1) * division + up;
    chop(at, 0.49, 'clap');
    if (density > 0.5) chop(at + 1, 0.36, 'chip');
  }
  if ((fill && density > 0.25) || density > 0.8) {
    const count = Math.min(division - 1, 2 + Math.round(density * 4));
    for (let i = count; i >= 1; i--) {
      const weight = 0.33 + 0.38 * (1 - (i - 1) / count);
      chop(length - i, weight, i === 1 ? 'snap' : i > 3 ? 'crush' : 'chip');
    }
  }

  // Sixteenth-note bursts and accelerating rolls leave a breath on the
  // turnaround. Alternate short and open hits to make the subdivision clear.
  for (let beat = 0; beat < beats; beat++) {
    const last = beat === beats - 1;
    const roll = (last && (fill || density > 0.73)) ||
      (beat === phrase % beats && density > 0.44) || density > 0.89;
    const fast = density > 0.6 || (density > 0.28 && (beat + bar) % 2 === 0);
    for (let j = 0; j < division; j++) {
      const step = beat * division + j;
      const accent = j === up;
      if (density < 0.19 && !accent) continue;
      if (!fast && !roll && j !== 0 && !accent) continue;
      if (j % 2 && (!roll || density < 0.32 || (j < 3 && density < 0.7))) continue;
      if (last && phrase === 2 && j > up && density < 0.84) continue;
      const t = time(step);
      const coveredHat = slots[step >> 1].hat > 0.56 && j % 2 === 0;
      if (coveredHat && !roll && !accent && density < 0.76) continue;
      const weight = (accent ? 0.32 : j % 2 ? 0.19 : 0.235) * (coveredHat ? 0.75 : 1);
      const voice = j % 2 ? 'tick' : accent && !roll ? 'open' : 'hiss';
      add('hat', step, t, weight, j % 2 ? 'roll' : 'pulse', voice);
    }
  }
}
