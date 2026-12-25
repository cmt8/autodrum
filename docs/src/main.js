import { icon, mountIcons } from './icons.js';
import { decode, Player, Session, RATE, DEMOS } from './audio.js';
import { adjustTiming, arrange, beatAt, DEFAULT_MIX } from './groove.js';
import { Timeline, timecode } from './timeline.js';

const $ = id => document.getElementById(id);
mountIcons();

const sheet = $('sheet'), body = $('sheet-body');
const player = new Player();
const timeline = new Timeline(seek);
let session, track, grid, name;
let muted = new Set();
let mix = { ...DEFAULT_MIX };
let animation, noticeTimer, redrawTimer, version = 0;
let inFlight = false, pending = false, loading = false, exporting = false;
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
  $('export').disabled = !track || value || pending || inFlight;
}

function refreshMixUI() {
  const ranges = [['drum-volume', 'volume-val', mix.volume], ['intensity', 'intensity-val', mix.intensity],
    ['monitor', null, player.monitor]];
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
    const off = muted.has(row.dataset.drum);
    const label = (off ? 'Unmute ' : 'Mute ') + row.querySelector('.instrument').textContent.trim().toLowerCase();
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
  $('tempo').textContent = Number(grid.bpm.toFixed(2));
  const meter = document.querySelector('.meter');
  meter.textContent = grid.triplets ? '12/8' : '4/4';
  meter.title = grid.triplets ? 'Four beats with triplet subdivisions' : 'Four beats with sixteenth-note subdivisions';
  $('tempo').title = grid.points ? 'Estimated tempo · follows timing changes' : 'Tempo in beats per minute';
  const advice = $('advice');
  const unsure = grid === track.grid && grid.confidence < 0.42;
  const empty = timeline.pattern.hits.length === 0;
  advice.hidden = !(unsure || empty);
  advice.querySelector('span').textContent = unsure ? 'The beat is unclear. Check the tempo and first beat.' :
    'No new hits fit this groove. Try more intensity or adjust the timing.';
  $('timing').title = grid === track.grid ? 'Adjust detected timing' : 'Edit manual timing';
}

function displayTrack(file, demo) {
  const ext = (file?.name || demo.file).split('.').pop().toUpperCase();
  name = file?.name.replace(/\.[^.]+$/, '') || demo.name;
  $('track-title').textContent = name;
  $('track-title').title = name;
  $('demo-badge').hidden = Boolean(file);
  $('format').textContent = /^[A-Z0-9]{2,5}$/.test(ext) ? ext : 'Audio';
  $('channels').textContent = player.source.numberOfChannels === 1 ? 'Mono' : 'Stereo';
  $('rate').title = 'Playback and export sample rate';
  const art = $('art');
  art.classList.toggle('dense', !file && demo === DEMOS.dense);
  art.classList.toggle('user', !!file);
  art.innerHTML = file ? icon('wave') : '';
  if (file) {
    let hue = 0;
    for (const character of name) hue = (hue * 31 + character.codePointAt(0)) % 360;
    art.style.background = 'linear-gradient(145deg,hsl(' + hue + ' 70% 56%),hsl(' + (hue + 40) + ' 45% 22%))';
  } else art.style.removeProperty('background');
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
    $('stage').textContent = value < 0.7 ? 'Finding drum hits…' : value < 1 ? 'Listening for the beat…' : 'Building the drum part…';
  };
  try {
    if (file && !file.size) throw new Error('The selected file is empty.');
    const { buffer, samples } = await decode(file, demo);
    if (id !== importID) return;
    const fresh = nextSession = new Session();
    const analysis = await fresh.analyze(buffer, samples, progress);
    if (id !== importID) return;
    const pattern = arrange(analysis, analysis.grid, DEFAULT_MIX.intensity);
    const result = await fresh.request('render', { hits: pattern.hits, muted: [] });
    if (id !== importID) return;
    version++;
    clearTimeout(redrawTimer);
    inFlight = pending = false;
    session?.close();
    session = fresh;
    nextSession = null;
    track = analysis;
    grid = track.grid;
    muted = new Set();
    mix = { ...DEFAULT_MIX };
    player.setTrack(buffer, result, mix.volume);
    timeline.setTrack(track);
    timeline.setPattern(pattern, muted);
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

// Collapse rapid slider changes into one outstanding request plus the latest
// desired pattern. Outdated worker results never replace a newer edit.
function refreshPattern(delay = 0) {
  const pattern = arrange(track, grid, mix.intensity);
  timeline.setPattern(pattern, muted);
  refreshTimingUI();
  $('export').disabled = true;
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
    const result = await active.request('render', { hits: timeline.pattern.hits, muted: [...muted] });
    if (job === version) player.setDrums(result, mix.volume);
  } catch (e) {
    if (active === session) notify(e.message);
  } finally {
    if (active === session) {
      inFlight = false;
      if (pending) renderLatest();
      else $('export').disabled = loading;
    }
  }
}

function seek(time) {
  if (!track) return;
  player.seek(time);
  timeline.update(player.position, player.playing);
}
function goBar(direction) {
  const { map } = timeline.pattern;
  const index = Math.min(map.count - 1, Math.max(0, timeline.currentBar + direction));
  seek(beatAt(map, index * 4));
}

function syncPlayback() {
  const playing = player.playing, action = playing ? 'Pause' : 'Play';
  $('play').innerHTML = icon(playing ? 'pause' : 'play');
  $('play').setAttribute('aria-label', action);
  $('play').title = action + ' (Space)';
  cancelAnimationFrame(animation);
  const tick = () => {
    timeline.update(player.position, player.playing);
    if (player.playing) animation = requestAnimationFrame(tick);
  };
  tick();
}

player.onEnd = syncPlayback;
$('play').onclick = async () => {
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
    player.updateMix(button.dataset.mode, mix.volume);
    refreshMixUI();
  };
}
for (const row of timeline.rows) {
  row.querySelector('.isolate').onclick = () => {
    const drum = row.dataset.drum;
    if (!muted.delete(drum)) muted.add(drum);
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
  player.updateMix(player.mode, mix.volume);
  refreshMixUI();
};
$('reset').onclick = () => {
  mix = { ...DEFAULT_MIX };
  muted.clear();
  player.updateMix(player.mode, mix.volume);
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
  const cursor = player.position;
  openSheet('Adjust timing', `
    <p class="copy">${grid.points ? 'Use ±10 ms to shift the part while following the recording. Entering a new tempo or beat one sets a fixed grid.' : 'Move the drum grid without changing the original audio.'}</p>
    <form id="timing-form">
      <div class="field-head"><label for="bpm-input">Tempo</label><small>Detected ${Number(track.grid.bpm.toFixed(2))} BPM</small></div>
      <div class="input-row">
        <div class="number"><input id="bpm-input" type="number" min="30" max="300" step="any" required value="${grid.bpm}"><span>BPM</span></div>
        <button type="button" class="button" id="half" aria-label="Halve tempo">½×</button>
        <button type="button" class="button" id="twice" aria-label="Double tempo">2×</button>
      </div>
      <div class="field-head"><label for="anchor-input">Downbeat position</label></div>
      <div class="input-row">
        <div class="number"><input id="anchor-input" type="number" step="any" min="-8000" max="${Math.ceil(track.duration * 1000)}" required value="${Number((grid.anchor * 1000).toFixed(2))}"><span>ms</span></div>
        <button type="button" class="button" id="earlier" aria-label="Shift 10 milliseconds earlier">−10</button>
        <button type="button" class="button" id="later" aria-label="Shift 10 milliseconds later">+10</button>
      </div>
      <button type="button" class="quiet link" id="at-cursor">${icon('pin')} Set beat one at ${timecode(cursor)}.${String(Math.floor(cursor % 1 * 1000)).padStart(3, '0')}</button>
      <label class="check"><input id="half-time" type="checkbox" ${grid.halfTime ? 'checked' : ''}>Half-time snare on beat 3</label>
      <label class="check"><input id="triplets" type="checkbox" ${grid.triplets ? 'checked' : ''}>Triplet subdivisions</label>
      <div class="dialog-actions">
        <button type="button" class="quiet" id="auto-timing">${icon('reset')} Use detected</button>
        <button class="button primary" type="submit">Apply timing</button>
      </div>
    </form>
  `, 'timing');
  const tempo = $('bpm-input'), anchor = $('anchor-input');
  let nudge = grid.points ? Math.round((grid.nudge || 0) * 1000) : null;
  anchor.oninput = () => { nudge = null; };
  const rescale = factor => {
    const value = tempo.valueAsNumber || grid.bpm;
    tempo.value = Math.min(300, Math.max(30, value * factor));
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
    const next = { bpm: tempo.valueAsNumber, anchor: anchor.valueAsNumber / 1000,
      halfTime: $('half-time').checked, triplets: $('triplets').checked };
    apply(adjustTiming(track.grid, next, nudge === null ? null : nudge / 1000));
  };
}
$('timing').onclick = showTiming;
$('advice').querySelector('button').onclick = showTiming;

function showExport() {
  const noDrums = mix.volume === 0 || !timeline.pattern.hits.some(h => !muted.has(h.instrument));
  const channel = player.source.numberOfChannels === 1 ? 'Mono' : 'Stereo';
  openSheet('Export WAV', `
    <p class="copy">Both files start at 0:00 and run for the full track. Your drum mix and mutes are included.</p>
    <button class="choice" id="download-mix">
      <span class="type">${icon('wave')}</span>
      <span><strong>Enhanced mix</strong><small>Original song with added drums · ${channel}</small></span>
      ${icon('download')}
    </button>
    <button class="choice" id="download-stem">
      <span class="type">${icon('file')}</span>
      <span><strong>Drums only</strong><small>Added drums in isolation · Mono</small></span>
      ${icon('download')}
    </button>
    <div class="export-meta">WAV &nbsp; · &nbsp; 16-bit PCM &nbsp; · &nbsp; ${RATE / 1000} kHz &nbsp; · &nbsp; ${$('duration').textContent}</div>
    <p class="copy warning" role="status" id="export-warning" ${noDrums ? '' : 'hidden'}>The added drums are silent with these settings.</p>
  `, 'export');
  $('download-mix').onclick = () => saveWav(false);
  $('download-stem').onclick = () => saveWav(true);
}

async function saveWav(drumsOnly) {
  if (exporting || !track) return;
  exporting = true;
  const buttons = [$('download-mix'), $('download-stem'), $('close')];
  buttons.forEach(b => { b.disabled = true; });
  const selected = buttons[Number(drumsOnly)];
  const status = selected.querySelector('strong');
  const label = status.textContent;
  status.textContent = 'Rendering…';
  try {
    const bytes = await session.request('export', { volume: mix.volume, drumsOnly });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
    link.download = name.replace(/[\\/:*?"<>|]/g, '-').slice(0, 160) + (drumsOnly ? ' - Drums.wav' : ' - Enhanced.wav');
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
    <div class="explain"><strong>2. Listen to the added part</strong>
    <p>The kick fills downbeats. When the song already has a strong kick, a short attack adds definition. The snare fills gaps, supports softer hits and plays around strong ones. Switch listening modes to compare.</p></div>
    <div class="explain"><strong>3. Make it fit</strong>
    <p>Drum volume at 75% follows the song’s level. Turn it up for more punch. Lower intensity for a simpler beat, or mute individual drums. To correct timing, pause on a downbeat and use Timing to set beat one. On less steady tracks the beat grid can follow timing changes. Use detected restores automatic timing.</p></div>
    <div class="explain"><strong>4. Export WAV</strong>
    <p>Save the enhanced mix, the added drums, or both. Playback volume and listening mode don’t affect your files.</p></div>
    <button class="button primary wide" id="got-it">Got it</button>
  `, 'help');
  $('got-it').onclick = closeSheet;
}
$('help').onclick = showHelp;
$('pattern-info').onclick = () => {
  openSheet('Reading the drum pattern', `
    <p class="copy">Each row shows the new hits for one drum. Each group is one beat. A bar shows ${grid?.triplets ? '12 triplet steps' : '16 sixteenth notes'}. Brighter blocks mark full hits, and dimmer blocks mark quieter accents.</p>
    <p class="copy">The pattern follows playback. Use the arrows to move by one bar or click the waveform to jump. The thin colored marks below the waveform show the same hits across the song.</p>
    <p class="copy">Mute any row with its speaker button. To change the pattern, adjust Intensity. Existing drums stay in the original song.</p>
    <button class="button primary wide" id="got-it">Got it</button>
  `, 'pattern');
  $('got-it').onclick = closeSheet;
};
const shortcuts = [
  ['Play or pause', 'Space'], ['Restart', 'Home'], ['Seek five seconds', '← →'],
  ['Previous or next bar', '[ ]'], ['Original, Enhanced, Drums only', '1 2 3'],
  ['Toggle loop', 'L'], ['Mute playback', 'M'], ['Adjust timing', 'T'], ['Import audio', 'I'], ['Export WAV', 'E']
];
$('shortcuts').onclick = () => openSheet('Keyboard shortcuts',
  shortcuts.map(([action, keys]) => '<div class="keys">' + action + '<span>' +
    keys.split(' ').map(k => '<kbd>' + k + '</kbd>').join('') + '</span></div>').join(''), 'shortcuts');

window.addEventListener('keydown', e => {
  if (sheet.open || !track || loading || e.altKey || e.metaKey || e.ctrlKey || e.target.matches('input')) return;
  if (e.key === ' ' && e.target.matches('button:focus-visible')) return;
  const actions = {
    ' ': () => $('play').click(), home: () => seek(0), end: () => seek(player.duration),
    arrowleft: () => seek(player.position - (e.shiftKey ? 0.05 : 5)),
    arrowright: () => seek(Math.min(player.duration - 0.01, player.position + (e.shiftKey ? 0.05 : 5))),
    '[': () => goBar(-1), ']': () => goBar(1),
    l: () => $('loop').click(), m: () => $('mute').click(), e: () => $('export').click(),
    i: showImport, t: showTiming, '?': () => $('shortcuts').click()
  };
  if (['1','2','3'].includes(e.key)) document.querySelectorAll('[data-mode]')[Number(e.key) - 1].click();
  else if (Object.hasOwn(actions, e.key.toLowerCase())) {
    e.preventDefault();
    if (!e.repeat || e.key.startsWith('Arrow')) actions[e.key.toLowerCase()]();
  }
});

refreshMixUI();
load(null, new URLSearchParams(location.search).get('demo') === 'dense' ? DEMOS.dense : DEMOS.funk);
