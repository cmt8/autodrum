import { icon, mountIcons } from './icons.js';
import { decode, Player, Session, RATE, DEMOS } from './audio.js';
import { adjustTiming, arrange, beatAt, DEFAULT_MIX, isHyper, playbackSpeed } from './groove.js';
import { Timeline, timecode } from './timeline.js';

const $ = id => document.getElementById(id);
mountIcons();

const sheet = $('sheet'), body = $('sheet-body');
const player = new Player();
const timeline = new Timeline(seek);
let session, track, grid, name;
let muted = new Set();
const query = new URLSearchParams(location.search);
// Keep existing demo links working after consolidating the fast modes.
const requested = query.get('mode');
let mix = { ...DEFAULT_MIX,
  style: ['hyper', 'hyperloop', 'hyperpop'].includes(requested) ? 'hyper' : 'adaptive',
  bassLevel: requested === 'hyperpop' || query.get('bass') === '0' ? 0 : DEFAULT_MIX.bassLevel,
  take: /^[1-8]$/.test(query.get('take')) ? Number(query.get('take')) - 1 : DEFAULT_MIX.take,
  poly: ['3', '5'].includes(query.get('poly')) ? Number(query.get('poly')) : 0 };
let animation, noticeTimer, redrawTimer, version = 0;
let inFlight = false, pending = false, loading = false, exporting = false, renderFailed = false;
let importID = 0, nextSession = null, lastMonitor = player.monitor;

function notify(message) {
  const notice = document.querySelector('.notice');
  notice.textContent = message;
  notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 3600);
}

function openSheet(title, html, role) {
  $('sheet-title').textContent = title;
  body.innerHTML = html;
  sheet.dataset.page = role;
  $('close').disabled = false;
  if (!sheet.open) sheet.showModal();
  else $('close').focus();
}
function closeSheet() {
  if (exporting) return;
  if (loading) cancelImport();
  sheet.close();
}
$('close').onclick = closeSheet;
sheet.addEventListener('cancel', e => { e.preventDefault(); closeSheet(); });
sheet.onclick = e => {
  const rect = sheet.getBoundingClientRect();
  if (e.target === sheet && (e.clientX < rect.left || e.clientX > rect.right ||
    e.clientY < rect.top || e.clientY > rect.bottom)) closeSheet();
};

function setBusy(value) {
  loading = value;
  $('studio').setAttribute('aria-busy', String(value));
  $('studio').inert = !track || value;
  $('export').disabled = !track || value || pending || inFlight || renderFailed;
}

function refreshStyleUI() {
  const hyper = isHyper(mix.style);
  const beats = grid?.beatsPerBar || 4;
  const cross = beats === 3 ? 4 : 3;
  for (const button of document.querySelectorAll('[data-style]')) {
    button.setAttribute('aria-pressed', String(button.dataset.style === mix.style));
  }
  for (const id of ['speed-control', 'reroll', 'bass-solo', 'bass-mix', 'section-label']) {
    $(id).hidden = !hyper;
  }
  $('take').textContent = 'Take ' + (mix.take + 1);
  $('reroll').setAttribute('aria-label', 'Take ' + (mix.take + 1) + ' of 8. Try the next bassline');
  $('pattern-heading').textContent = hyper ? 'Pattern' : 'Drum pattern';
  $('pattern-info').title = hyper ? 'About the remix pattern' : 'About the drum pattern';
  $('pattern-info').setAttribute('aria-label', $('pattern-info').title);
  $('speed').value = Math.round(mix.speed * 100);
  $('polyrhythm').setAttribute('aria-checked', String(Boolean(mix.poly)));
  $('ratio-control').hidden = $('poly-mix').hidden = !mix.poly;
  $('ratio').options[0].textContent = cross + ':' + beats;
  $('ratio').options[1].textContent = '5:' + beats;
  if (mix.poly) $('ratio').value = mix.poly;
  const help = 'Add ' + cross + ' or 5 evenly spaced percussion hits over ' + beats + ' beats.';
  $('poly-help').textContent = $('polyrhythm').title = help;
  $('ratio').title = (mix.poly === 5 ? 5 : cross) + ' percussion hits over ' + beats + ' beats';
  document.querySelector('.rack').classList.toggle('has-poly', Boolean(mix.poly));
  $('studio').classList.toggle('hyper', hyper);
}

function refreshMixUI() {
  timeline.listen(player.mode, mix);
  const ranges = [['drum-volume', 'volume-val', mix.volume], ['intensity', 'intensity-val', mix.intensity],
    ['bass-level', 'bass-val', mix.bassLevel],
    ['poly-level', 'poly-val', mix.polyLevel], ['monitor', null, player.monitor]];
  for (const [id, output, value] of ranges) {
    const percent = Math.round(value * 100);
    $(id).value = percent;
    $(id).style.setProperty('--progress', percent + '%');
    $(id).setAttribute('aria-valuetext', percent + '%');
    if (output) $(output).textContent = percent + '%';
  }
  for (const button of document.querySelectorAll('[data-mode]')) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === player.mode));
  }
  for (const row of timeline.rows) {
    const button = row.querySelector('.isolate');
    const off = muted.has(row.dataset.drum) || (row.dataset.drum === 'bass' && !mix.bassLevel);
    const label = (off ? 'Unmute ' : 'Mute ') +
      (row.dataset.drum === 'perc' ? 'percussion' : row.querySelector('.instrument').textContent.trim().toLowerCase());
    button.innerHTML = icon(off ? 'muted' : 'volume');
    button.setAttribute('aria-pressed', String(off));
    button.setAttribute('aria-label', label);
    button.title = label;
  }
  const silent = player.monitor === 0;
  $('mute').innerHTML = icon(silent ? 'muted' : 'volume');
  $('mute').setAttribute('aria-pressed', String(silent));
  $('mute').setAttribute('aria-label', silent ? 'Unmute playback' : 'Mute playback');
  $('mute').title = $('mute').getAttribute('aria-label') + ' (M)';
}

function refreshTimingUI() {
  refreshStyleUI();
  const beats = grid.beatsPerBar || 4;
  $('tempo').textContent = Number((grid.bpm * playbackSpeed(mix)).toFixed(2));
  const meter = document.querySelector('.meter');
  meter.textContent = grid.triplets ? 3 * beats + '/8' : beats + '/4';
  meter.title = beats + ' beats with ' + (grid.triplets ? 'triplet' : 'straight') + ' subdivisions';
  $('tempo').title = 'Source tempo ' + Number(grid.bpm.toFixed(2)) + ' BPM' +
    (grid.phrased ? ' · estimated from chord changes' : grid.tonal ? ' · follows melodic attacks' : grid.points ? ' · follows timing changes' : '');
  const advice = $('advice');
  const unsure = grid === track.grid && (grid.confidence < 0.42 || grid.phrased);
  const empty = timeline.pattern.hits.length === 0;
  advice.hidden = !(unsure || empty);
  advice.querySelector('span').textContent = grid.phrased ? 'Beat estimated from chord changes. Check the timing by ear.' :
    unsure ? 'The beat is unclear. Check the tempo and first beat.' :
    'No new hits fit this groove. Try more intensity or adjust the timing.';
  $('timing').title = grid === track.grid ? 'Adjust detected timing' : 'Edit manual timing';
}

function displayTrack(file, demo) {
  const ext = (file?.name || demo.file).split('.').pop().toUpperCase();
  name = file?.name.replace(/\.[^.]+$/, '') || demo.name;
  $('track-title').textContent = name;
  $('track-title').title = name;
  $('track-title').style.setProperty('--characters', Math.max(1, Array.from(name).length));
  $('demo-badge').hidden = Boolean(file);
  $('format').textContent = /^[A-Z0-9]{2,5}$/.test(ext) ? ext : 'Audio';
  $('channels').textContent = player.source.numberOfChannels === 1 ? 'Mono' : 'Stereo';
  $('rate').title = 'Playback and export sample rate';
  const art = $('art');
  let hue = demo === DEMOS.dense ? 87 : 0;
  if (file) {
    for (const character of name) hue = (hue * 31 + character.codePointAt(0)) % 360;
  }
  art.style.setProperty('--disc-hue', hue + 'deg');
  $('start-status').hidden = true;
  refreshMixUI();
  refreshTimingUI();
  syncPlayback();
}

function cancelImport() {
  importID++;
  nextSession?.close();
  nextSession = null;
  setBusy(false);
  if (!track) $('start-status').textContent = 'Import a song to get started';
}

async function load(file = null, demo = DEMOS.funk) {
  if (exporting) return;
  if (loading) cancelImport();
  const id = ++importID;
  player.pause();
  syncPlayback();
  setBusy(true);
  const showProgress = file || track;
  if (showProgress) {
    openSheet('Preparing your track', '<p class="copy filename"></p><progress max="100" value="5"></progress><p class="copy" id="stage">Decoding audio…</p>', 'load');
    body.querySelector('.filename').textContent = file?.name || demo.name;
  }
  const progress = value => {
    if (id !== importID || !showProgress) return;
    body.querySelector('progress').value = 15 + 85 * value;
    $('stage').textContent = value < 0.7 ? 'Finding drum hits…' : value < 0.96 ? 'Listening for the beat…' :
      value < 1 ? 'Following the bass notes…' : isHyper(mix.style) ? 'Building the remix…' : 'Building the drum part…';
  };
  try {
    if (file && !file.size) throw new Error('The selected file is empty.');
    const { buffer, samples } = await decode(file, demo);
    if (id !== importID) return;
    const fresh = nextSession = new Session();
    const analysis = await fresh.analyze(buffer, samples, progress);
    if (id !== importID) return;
    const next = { ...DEFAULT_MIX, style: mix.style, speed: mix.speed, poly: mix.poly, take: mix.take,
      bassLevel: mix.bassLevel };
    const pattern = arrange(analysis, analysis.grid, next.intensity, next);
    const result = await fresh.render(pattern, []);
    if (id !== importID) return;
    version++;
    clearTimeout(redrawTimer);
    inFlight = pending = renderFailed = false;
    rendering(false);
    session?.close();
    session = fresh;
    nextSession = null;
    track = analysis;
    grid = track.grid;
    muted = new Set();
    mix = next;
    player.setTrack(buffer, result, mix);
    timeline.setTrack(track, result.previews);
    timeline.setPattern(pattern, muted, mix.bassLevel);
    displayTrack(file, demo);
    if (showProgress) sheet.close();
  } catch (e) {
    if (id !== importID) return;
    nextSession?.close();
    nextSession = null;
    if (!track) $('start-status').textContent = 'Import a song to get started';
    openSheet('Couldn’t load the track', '<p class="copy"></p><button class="button primary wide" id="retry">Choose another file</button>', 'error');
    body.querySelector('p').textContent = e.message || 'Try a shorter recording or another audio format.';
    $('retry').onclick = () => $('file').click();
  } finally {
    if (id === importID) setBusy(false);
  }
}

function rendering(busy) {
  $('studio').classList.toggle('rendering', busy);
  $('bass-solo').disabled = busy && !player.bass;
  const speed = playbackSpeed(mix);
  const status = speed === player.speed ? (speed === 1 ? 'Updating drums…' : 'Updating remix…') :
    'Preparing ' + speed.toFixed(2) + '× audio…';
  $('processing').textContent = busy ? status : '';
}

// Collapse rapid slider changes into one outstanding request plus the latest
// desired pattern. Outdated worker results never replace a newer edit.
function refreshPattern(delay = 0) {
  if (!isHyper(mix.style) && player.mode === 'bass') {
    player.updateMix('enhanced', mix);
    refreshMixUI();
  }
  const pattern = arrange(track, grid, mix.intensity, mix);
  timeline.setPattern(pattern, muted, mix.bassLevel);
  refreshTimingUI();
  $('export').disabled = true;
  rendering(true);
  pending = true;
  version++;
  clearTimeout(redrawTimer);
  redrawTimer = setTimeout(renderLatest, delay);
}

async function renderLatest() {
  if (!pending || inFlight) return;
  const job = version, active = session;
  inFlight = true;
  pending = false;
  try {
    const result = await active.render(timeline.pattern, muted, player.speed);
    if (job === version) {
      player.setDrums(result, mix);
      timeline.listen(player.mode, mix, result.previews);
      timeline.update(player.sourceTime, player.playing);
      renderFailed = false;
    }
  } catch (e) {
    if (active === session && job === version) {
      renderFailed = true;
      notify(e.message);
    }
  } finally {
    if (active === session) {
      inFlight = false;
      if (pending) renderLatest();
      else {
        rendering(false);
        $('export').disabled = loading || renderFailed;
      }
    }
  }
}

function seek(time) {
  if (!track) return;
  player.seek(time / player.speed);
  timeline.update(player.sourceTime, player.playing);
}
function goBar(direction) {
  const { map } = timeline.pattern;
  const index = Math.min(map.count - 1, Math.max(0, timeline.currentBar + direction));
  seek(beatAt(map, index * map.beats));
}

function syncPlayback() {
  const playing = player.playing, action = playing ? 'Pause' : 'Play';
  $('play').innerHTML = icon(playing ? 'pause' : 'play');
  $('play').setAttribute('aria-label', action);
  $('play').title = action + ' (Space)';
  $('disc').setAttribute('aria-label', action + ' track');
  $('disc').title = action;
  cancelAnimationFrame(animation);
  const tick = () => {
    timeline.update(player.sourceTime, player.playing);
    if (player.playing) animation = requestAnimationFrame(tick);
  };
  tick();
}

player.onEnd = syncPlayback;
$('disc').onclick = $('play').onclick = async () => {
  if (!track || loading) return;
  if (player.playing) player.pause();
  else {
    try { await player.unlock(); if (!loading) player.play(); }
    catch { return notify('Playback is unavailable. Allow audio in your browser and try again.'); }
  }
  syncPlayback();
};
$('rewind').onclick = () => seek(0);
$('loop').onclick = () => {
  player.setLoop(!player.loop);
  $('loop').setAttribute('aria-pressed', String(player.loop));
};
$('bar-prev').onclick = () => goBar(-1);
$('bar-next').onclick = () => goBar(1);

for (const button of document.querySelectorAll('[data-mode]')) {
  button.onclick = () => {
    player.updateMix(button.dataset.mode, mix);
    refreshMixUI();
  };
}
for (const button of document.querySelectorAll('[data-style]')) {
  button.onclick = () => {
    if (mix.style === button.dataset.style) return;
    mix.style = button.dataset.style;
    refreshPattern();
  };
}
$('speed').onchange = () => {
  mix.speed = Number($('speed').value) / 100;
  refreshPattern(65);
};
$('reroll').onclick = () => {
  mix.take = (mix.take + 1) % 8;
  refreshPattern();
};
$('bass-level').oninput = e => {
  const wasActive = mix.bassLevel > 0;
  mix.bassLevel = e.target.valueAsNumber / 100;
  player.updateMix(player.mode, mix);
  refreshMixUI();
  if (wasActive !== (mix.bassLevel > 0)) timeline.setPattern(timeline.pattern, muted, mix.bassLevel);
};
$('polyrhythm').onclick = () => {
  mix.poly = mix.poly ? 0 : Number($('ratio').value);
  muted.delete('perc');
  refreshMixUI();
  refreshPattern();
};
$('ratio').onchange = () => {
  mix.poly = Number($('ratio').value);
  refreshPattern();
};
$('poly-level').oninput = e => {
  mix.polyLevel = e.target.valueAsNumber / 100;
  refreshMixUI();
  refreshPattern(65);
};
for (const row of timeline.rows) {
  row.querySelector('.isolate').onclick = () => {
    const drum = row.dataset.drum;
    if (drum === 'bass' && !mix.bassLevel) {
      // A drums-only link starts with the bass fader at zero. Its speaker
      // button should immediately bring back an audible bassline.
      muted.delete('bass');
      mix.bassLevel = DEFAULT_MIX.bassLevel;
      player.updateMix(player.mode, mix);
    } else if (!muted.delete(drum)) muted.add(drum);
    refreshMixUI();
    refreshPattern();
  };
}
$('intensity').oninput = e => {
  mix.intensity = e.target.valueAsNumber / 100;
  refreshMixUI();
  refreshPattern(65);
};
$('drum-volume').oninput = e => {
  mix.volume = e.target.valueAsNumber / 100;
  player.updateMix(player.mode, mix);
  refreshMixUI();
};
$('reset').onclick = () => {
  mix = { ...DEFAULT_MIX };
  $('ratio').value = '3';
  muted.clear();
  player.updateMix(player.mode, mix);
  refreshMixUI();
  refreshPattern();
};
$('monitor').oninput = e => {
  player.setMonitor(e.target.valueAsNumber / 100);
  if (player.monitor > 0) lastMonitor = player.monitor;
  refreshMixUI();
};
$('mute').onclick = () => {
  player.setMonitor(player.monitor > 0 ? 0 : lastMonitor);
  refreshMixUI();
};

function showImport() {
  if (loading) cancelImport();
  openSheet('Import audio', `
    <button id="browse">
      ${icon('upload')}
      <strong>Drop a song here or <span>browse files</span></strong>
      <small>WAV, MP3, FLAC and other browser-supported audio</small>
    </button>
    <p class="privacy">${icon('lock')} Audio is processed on this device.</p>
    <div class="separator">Demo tracks</div>
    <button id="dense-demo" class="choice">
      <span class="art dense"></span>
      <span><strong>Rush Hour</strong><small>Dense dance mix · 128 BPM</small></span>
      ${icon('right')}
    </button>
    <button id="demo" class="choice">
      <span class="art"></span>
      <span><strong>After Hours</strong><small>Sparse funk · 120 BPM</small></span>
      ${icon('right')}
    </button>
  `, 'import');
  $('browse').onclick = () => $('file').click();
  $('demo').onclick = () => load();
  $('dense-demo').onclick = () => load(null, DEMOS.dense);
}
$('import').onclick = showImport;
$('file').onchange = e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) load(file);
};

const mask = document.querySelector('.drop-mask');
let dragDepth = 0;
const endDrag = () => {
  dragDepth = 0;
  mask.hidden = true;
  sheet.classList.remove('drag');
};
document.addEventListener('dragenter', e => {
  if (!e.dataTransfer.types.includes('Files') || exporting) return;
  e.preventDefault();
  dragDepth++;
  if (sheet.open) sheet.classList.add('drag');
  else mask.hidden = false;
});
document.addEventListener('dragover', e => { e.preventDefault(); });
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) endDrag(); });
document.addEventListener('drop', e => {
  e.preventDefault();
  endDrag();
  if (e.dataTransfer.files[0] && !exporting) load(e.dataTransfer.files[0]);
});
window.addEventListener('blur', endDrag);

function showTiming() {
  const speed = playbackSpeed(mix);
  const cursor = player.sourceTime / speed;
  const displayed = Number((grid.bpm * speed).toFixed(5));
  const maxTempo = Math.max(300, 300 * speed);
  openSheet('Adjust timing', `
    <p class="copy">${grid.points ? 'Use ±10 ms to shift the part while following the recording. Entering a new tempo or beat one sets a fixed grid.' : 'Move the drum grid without changing the original audio.'}</p>
    <form id="timing-form">
      <div class="field-head"><label for="bpm-input">Tempo</label><small>Detected ${Number((track.grid.bpm * speed).toFixed(2))} BPM${speed > 1 ? ' at ' + speed.toFixed(2) + '×' : ''}</small></div>
      <div class="input-row">
        <div class="number"><input id="bpm-input" type="number" min="30" max="${maxTempo}" step="any" required value="${displayed}"><span>BPM</span></div>
        <button type="button" class="button" id="half" aria-label="Halve tempo">½×</button>
        <button type="button" class="button" id="twice" aria-label="Double tempo">2×</button>
      </div>
      <div class="field-head"><label for="anchor-input">Downbeat position</label></div>
      <div class="input-row">
        <div class="number"><input id="anchor-input" type="number" step="any" min="-8000" max="${Math.ceil(track.duration * 1000 / speed)}" required value="${Number((grid.anchor * 1000 / speed).toFixed(2))}"><span>ms</span></div>
        <button type="button" class="button" id="earlier" aria-label="Shift 10 milliseconds earlier">−10</button>
        <button type="button" class="button" id="later" aria-label="Shift 10 milliseconds later">+10</button>
      </div>
      <button type="button" class="quiet link" id="at-cursor">${icon('pin')} Set beat one at ${timecode(cursor)}.${String(Math.floor(cursor % 1 * 1000)).padStart(3, '0')}</button>
      <label class="check"><input id="half-time" type="checkbox" ${grid.halfTime ? 'checked' : ''}>Half-time snare on beat 3</label>
      <label class="check"><input id="three-beats" type="checkbox" ${grid.beatsPerBar === 3 ? 'checked' : ''}>Three beats per bar</label>
      <label class="check"><input id="triplets" type="checkbox" ${grid.triplets ? 'checked' : ''}>Triplet subdivisions</label>
      <div class="dialog-actions">
        <button type="button" class="quiet" id="auto-timing">${icon('reset')} Use detected</button>
        <button class="button primary" type="submit">Apply timing</button>
      </div>
    </form>
  `, 'timing');
  const tempo = $('bpm-input'), anchor = $('anchor-input');
  const setMeter = () => {
    $('half-time').disabled = $('three-beats').checked;
    if ($('three-beats').checked) $('half-time').checked = false;
  };
  $('three-beats').onchange = setMeter;
  setMeter();
  let nudge = grid === track.grid || grid.nudge != null ? (grid.nudge || 0) * 1000 / speed : null;
  anchor.oninput = () => { nudge = null; };
  const rescale = factor => {
    const value = tempo.valueAsNumber || displayed;
    tempo.value = Math.min(maxTempo, Math.max(30, value * factor));
  };
  const shift = ms => {
    const position = (anchor.valueAsNumber || 0) + ms;
    if (position < +anchor.min || position > +anchor.max) return;
    if (nudge !== null) nudge += ms;
    anchor.value = +position.toFixed(2);
  };
  $('half').onclick = () => rescale(0.5);
  $('twice').onclick = () => rescale(2);
  $('earlier').onclick = () => shift(-10);
  $('later').onclick = () => shift(10);
  $('at-cursor').onclick = () => { nudge = null; anchor.value = Math.round(cursor * 1000); };
  const apply = next => {
    grid = next;
    refreshPattern();
    closeSheet();
  };
  $('auto-timing').onclick = () => apply(track.grid);
  $('timing-form').onsubmit = e => {
    e.preventDefault();
    const next = { bpm: tempo.valueAsNumber === displayed ? grid.bpm : tempo.valueAsNumber / speed,
      anchor: anchor.valueAsNumber * speed / 1000, beatsPerBar: $('three-beats').checked ? 3 : 4,
      halfTime: $('half-time').checked, triplets: $('triplets').checked };
    apply(adjustTiming(track.grid, next, nudge === null ? null : nudge * speed / 1000));
  };
}
$('timing').onclick = showTiming;
$('advice').querySelector('button').onclick = showTiming;

function showExport() {
  const noDrums = mix.volume === 0 || !timeline.pattern.hits.some(h => h.gain && !muted.has(h.instrument));
  const channel = player.source.numberOfChannels === 1 ? 'Mono' : 'Stereo';
  const { speed, poly, beats } = timeline.pattern.map;
  const loop = Boolean(timeline.pattern.loop);
  const mode = speed === 1 ? 'Adaptive' :
    'Hyper · Take ' + (mix.take + 1) + ' at ' + speed.toFixed(2) + '×';
  const noBass = !mix.bassLevel || muted.has('bass') || !timeline.pattern.loop?.notes.length;
  const warning = [noDrums && 'Drums', loop && noBass && 'Bass'].filter(Boolean).join(' and ');
  const extra = loop ? `
    <button class="choice" id="download-bass">
      <span class="type">${icon('synth')}</span>
      <span><strong>Bass only</strong><small>Generated synth bass · Mono</small></span>
      ${icon('download')}
    </button>
    <button class="choice" id="download-bed">
      <span class="type">${icon('wave')}</span>
      <span><strong>Song only</strong><small>Original audio at the selected speed · ${channel}</small></span>
      ${icon('download')}
    </button>` : '';
  openSheet('Export WAV', `
    <p class="copy">${mode}${poly ? ' with ' + poly + ':' + beats + ' polyrhythm' : ''}. All files start at 0:00 and include your levels and mutes.${loop ? ' Stack the three stems at unity gain to recreate the mix.' : ''}</p>
    <button class="choice" id="download-mix">
      <span class="type">${icon('wave')}</span>
      <span><strong>Enhanced mix</strong><small>${loop && !noBass ? 'Song, drums and bass' : 'Song with added drums'} · ${channel}</small></span>
      ${icon('download')}
    </button>
    <button class="choice" id="download-stem">
      <span class="type">${icon('file')}</span>
      <span><strong>Drums only</strong><small>Added drums in isolation · Mono</small></span>
      ${icon('download')}
    </button>
    ${extra}
    <div class="export-meta">WAV &nbsp; · &nbsp; 16-bit PCM &nbsp; · &nbsp; ${RATE / 1000} kHz &nbsp; · &nbsp; ${$('duration').textContent}</div>
    <p class="copy warning" role="status" id="export-warning" ${warning ? '' : 'hidden'}>${warning} will be silent with these settings.</p>
  `, 'export');
  for (const id of ['mix', 'stem', 'bass', 'bed']) {
    const button = $('download-' + id);
    if (button) button.onclick = () => saveWav(id === 'stem' ? 'drums' : id, button);
  }
}

async function saveWav(part, selected) {
  if (exporting || !track) return;
  exporting = true;
  const buttons = [...body.querySelectorAll('button.choice'), $('close')];
  buttons.forEach(b => { b.disabled = true; });
  const status = selected.querySelector('strong');
  const label = status.textContent;
  status.textContent = 'Rendering…';
  try {
    const bytes = await session.request('export', { volume: mix.volume, bassLevel: mix.bassLevel, part });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
    const { speed, poly, beats } = timeline.pattern.map;
    const style = timeline.pattern.loop ? ' - Hyper ' + speed.toFixed(2) + 'x - Take ' + (mix.take + 1) : '';
    const cross = poly ? ' - ' + poly + ' over ' + beats : '';
    link.download = name.replace(/[\\/:*?"<>|]/g, '-').slice(0, 160) + style + cross +
      ' - ' + ({ mix: 'Enhanced', drums: 'Drums', bass: 'Bass', bed: 'Song only' })[part] + '.wav';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    selected.lastElementChild.outerHTML = icon('check');
    selected.classList.add('saved');
  } catch (e) {
    const error = $('export-warning');
    error.hidden = false;
    error.textContent = 'Export failed. ' + e.message;
  } finally {
    status.textContent = label;
    exporting = false;
    buttons.forEach(b => { b.disabled = false; });
  }
}
$('export').onclick = showExport;

function showHelp() {
  openSheet('How AutoDrum works', `
    <div class="explain"><strong>1. Import a song</strong>
    <p>Choose a file or drop it anywhere. AutoDrum finds the pulse and listens for existing percussion in your browser.</p></div>
    <div class="explain"><strong>2. Choose a mode</strong>
    <p>Adaptive fills gaps at the original speed. Hyper raises speed and pitch together, then adds fast drums and optional synth bass. Original plays the song at the selected speed for comparison.</p></div>
    <div class="explain"><strong>Shape the bassline</strong>
    <p>In Hyper, click Take or press R to try eight bass patterns. Use Bass only to hear the synth. Mute the Bass row or set Bass level to zero to keep just the song and drums.</p></div>
    <div class="explain"><strong>3. Add a polyrhythm</strong>
    <p>Turn on Polyrhythm for an independent percussion part. For example, 3:4 plays three evenly spaced hits across four beats. Try 5:4 for a busier part. Adjust its own level or mute the Perc row.</p></div>
    <div class="explain"><strong>4. Make it fit</strong>
    <p>Drum volume at 75% follows the song’s level. Lower intensity for a simpler beat. To correct timing, pause on a downbeat and use Timing to set beat one. Use detected restores automatic timing.</p></div>
    <div class="explain"><strong>5. Export WAV</strong>
    <p>Save the mix or isolated stems. Hyper also exports the synth bass and song separately. Playback volume and listening mode don’t affect the files.</p></div>
    <button class="button primary wide" id="got-it">Got it</button>
  `, 'help');
  $('got-it').onclick = closeSheet;
}
$('help').onclick = showHelp;
$('pattern-info').onclick = () => {
  const { beats, division, poly } = timeline.pattern.map;
  openSheet('Reading the pattern', `
    <p class="copy">Each bar has ${beats} beats with ${division} steps per beat. Blue blocks mark full hits and lighter blocks mark quieter accents.</p>
    ${timeline.pattern.loop ? '<p class="copy">The bass lane shows note pitch and length. The label beside Pattern shows the current bass section.</p>' : ''}
    ${poly ? '<p class="copy">The Perc row divides the same bar into ' + poly + ' equal pulses. Each hit starts at the blue edge.</p>' : ''}
    <p class="copy">Use the arrows to move by one bar or tap the waveform to jump. Choose Drums only${timeline.pattern.loop ? ' or Bass only' : ''} to see where that part plays.</p>
    <p class="copy">Mute any row with its speaker button. To change the density, adjust Intensity. Existing drums stay in the original song.</p>
    <button class="button primary wide" id="got-it">Got it</button>
  `, 'pattern');
  $('got-it').onclick = closeSheet;
};
const shortcuts = [
  ['Play or pause', 'Space'], ['Restart', 'Home'], ['Seek five seconds', '← →'],
  ['Previous or next bar', '[ ]'], ['Original, Enhanced, Drums only', '1 2 3'],
  ['Bass only in Hyper', '4'], ['Next Hyper take', 'R'],
  ['Toggle loop', 'L'], ['Mute playback', 'M'], ['Adjust timing', 'T'], ['Import audio', 'I'], ['Export WAV', 'E']
];
$('shortcuts').onclick = () => openSheet('Keyboard shortcuts',
  shortcuts.map(([action, keys]) => '<div class="keys">' + action + '<span>' +
    keys.split(' ').map(k => '<kbd>' + k + '</kbd>').join('') + '</span></div>').join(''), 'shortcuts');

window.addEventListener('keydown', e => {
  if (sheet.open || !track || loading || e.altKey || e.metaKey || e.ctrlKey || e.target.matches('input,select')) return;
  if (e.key === ' ' && e.target.matches('button:focus-visible')) return;
  const actions = {
    ' ': () => $('play').click(), home: () => seek(0), end: () => seek(track.duration),
    arrowleft: () => seek((player.position - (e.shiftKey ? 0.05 : 5)) * player.speed),
    arrowright: () => seek(Math.min(player.duration - 0.01, player.position + (e.shiftKey ? 0.05 : 5)) * player.speed),
    '[': () => goBar(-1), ']': () => goBar(1),
    l: () => $('loop').click(), m: () => $('mute').click(), e: () => $('export').click(),
    i: showImport, t: showTiming, '?': () => $('shortcuts').click(),
    r: () => { if (!$('reroll').hidden) $('reroll').click(); },
    4: () => { if (!$('bass-solo').hidden) $('bass-solo').click(); }
  };
  if (['1','2','3'].includes(e.key)) document.querySelectorAll('[data-mode]')[Number(e.key) - 1].click();
  else if (Object.hasOwn(actions, e.key.toLowerCase())) {
    e.preventDefault();
    if (!e.repeat || e.key.startsWith('Arrow')) actions[e.key.toLowerCase()]();
  }
});

refreshMixUI();
refreshStyleUI();
load(null, query.get('demo') === 'dense' ? DEMOS.dense : DEMOS.funk);
