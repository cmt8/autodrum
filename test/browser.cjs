// Run "npm run build" first. Uses an isolated browser, including a pass with
// networking completely disabled. Audio fixtures never leave this process.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');

async function verify(browser, url) {
  const offline = !url;
  const context = await browser.newContext({ offline, acceptDownloads:true, viewport:{width:1280,height:720} });
  const page = await context.newPage();
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => requests.push([r.method(),r.url()]));
  page.setDefaultTimeout(10000);
  try {
    if (offline) await page.setContent(fs.readFileSync('dist/AutoDrum.html','utf8'));
    else await page.goto(url);
    const ready = () => page.waitForSelector('#studio[aria-busy=false]');
    await ready();
    assert.equal(await page.textContent('#tempo'),'120');
    assert.equal(await page.textContent('#bars'),'16');
    assert.equal(await page.locator('.snare .hit').count(),2);
    assert.equal(await page.locator('#chaos').count(),0);
    for (const id of ['.bass','#reroll','#bass-solo','#bass-level']) assert.ok(await page.isHidden(id));
    assert.equal(await page.locator('[data-style]').count(),2);
    for (const id of ['#adaptive','#hyper']) assert.ok(await page.isVisible(id));
    await page.evaluate(() => Promise.all([...document.images].map(img => img.decode())));
    const discMotion = () => page.locator('#art').evaluate(el => getComputedStyle(el).animationPlayState);
    assert.equal(await discMotion(), 'paused');
    const range = (selector,value) => page.locator(selector).evaluate((input,value) => {
      input.value=value;
      input.dispatchEvent(new Event('input',{bubbles:true}));
    },value);
    await page.click('#disc');
    await page.waitForSelector('#play[aria-label=Pause]');
    assert.equal(await page.getAttribute('#disc','aria-label'), 'Pause track');
    assert.equal(await discMotion(), 'running');
    await page.emulateMedia({ reducedMotion:'reduce' });
    assert.equal(await page.locator('#art').evaluate(el => getComputedStyle(el).animationName), 'none');
    await page.emulateMedia({ reducedMotion:'no-preference' });
    await page.waitForFunction(()=>document.getElementById('elapsed').textContent==='0:01');
    for (const mode of ['original','drums','enhanced']) {
      await page.click('[data-mode='+mode+']');
      assert.equal(await page.getAttribute('[data-mode='+mode+']','aria-pressed'),'true');
      assert.equal(await page.getAttribute('#play','aria-label'),'Pause');
    }
    await page.click('#play');
    assert.equal(await page.getAttribute('#disc','aria-label'), 'Play track');
    assert.equal(await discMotion(), 'paused');
    await page.click('#rewind');
    await page.click('#bar-next');
    assert.equal(await page.textContent('#elapsed'),'0:02');
    await page.click('#bar-prev');
    await page.locator('#timeline').click();
    assert.equal(await page.textContent('#bar'),'9');
    await page.click('#rewind');
    await page.click('#loop');
    assert.equal(await page.getAttribute('#loop','aria-pressed'),'true');
    await page.click('#loop');
    await page.click('#mute');
    assert.equal(await page.inputValue('#monitor'),'0');
    await page.click('#mute');
    await range('#drum-volume','33');
    await range('#intensity','0');
    assert.equal(await page.textContent('#volume-val'),'33%');
    assert.equal(await page.locator('.hat .hit,.kick .hit').count(),0);
    await page.click('.snare .isolate');
    assert.equal(await page.getAttribute('.snare .isolate','aria-pressed'),'true');
    await page.click('#reset');
    assert.equal(await page.getAttribute('.snare .isolate','aria-pressed'),'false');
    assert.equal(await page.textContent('#intensity-val'),'60%');
    await page.click('#timing');
    await page.click('#half');
    await page.click('#later');
    await page.click('#half-time');
    await page.click('#timing-form [type=submit]');
    assert.equal(await page.textContent('#tempo'),'60');
    assert.equal(await page.locator('.snare .hit').count(),1);
    await page.click('#timing');
    assert.equal(await page.inputValue('#anchor-input'),'10');
    await page.click('#auto-timing');
    assert.equal(await page.textContent('#tempo'),'120');
    await page.click('#timing');
    await page.click('#triplets');
    await page.click('#timing-form [type=submit]');
    assert.equal(await page.locator('.snare .step').count(),12);
    assert.equal(await page.textContent('.meter'),'12/8');
    await page.click('#timing');
    await page.click('#auto-timing');
    assert.equal(await page.locator('.snare .step').count(),16);
    assert.equal(await page.textContent('.meter'),'4/4');
    await page.click('#export');
    const wav = async (id,seconds = 32,silent = false) => {
      const [file]=await Promise.all([page.waitForEvent('download'),page.click('#'+id)]);
      const raw=fs.readFileSync(await file.path());
      assert.equal(raw.toString('ascii',0,4),'RIFF');
      assert.equal(raw.toString('ascii',8,12),'WAVE');
      assert.equal(raw.readUInt32LE(4),raw.length-8);
      assert.equal(raw.readUInt32LE(40),raw.length-44);
      assert.equal(raw.readUInt16LE(34),16);
      assert.equal(raw.readUInt32LE(24),44100);
      const samples = new Int16Array(raw.buffer,raw.byteOffset+44,(raw.length-44)/2);
      let peak=0;
      for (const v of samples) peak=Math.max(peak,Math.abs(v));
      assert.ok(silent ? peak===0 : peak>1000 && peak<32100, 'Unexpected output peak '+peak);
      const channels=raw.readUInt16LE(22);
      assert.ok(Math.abs(samples.length/channels - seconds*44100) <= (seconds===32?0:2304));
      if (process.env.SAVE_WAV && !offline) fs.writeFileSync(path.join(process.env.SAVE_WAV,file.suggestedFilename()),raw);
      return {channels,raw,samples,name:file.suggestedFilename()};
    };
    const mix=await wav('download-mix'), stem=await wav('download-stem');
    assert.equal(await page.locator('#download-bass, #download-bed').count(),0);
    assert.equal(mix.channels,2);
    assert.equal(stem.channels,1);
    assert.equal(mix.samples.length,stem.samples.length*2);
    await page.click('#close');
    const bad={name:'invalid.mp3',mimeType:'audio/mpeg',buffer:Buffer.from('not music')};
    await page.click('#import');
    await page.setInputFiles('#file',bad);
    await page.waitForSelector('dialog[data-page=error]');
    await page.click('#close');
    assert.equal(await page.textContent('#track-title'),'After Hours');
    const file={name:'Imported drums.wav',mimeType:'audio/wav',buffer:stem.raw};
    await page.click('#import');
    const chooser=page.waitForEvent('filechooser');
    await page.click('#browse');
    await (await chooser).setFiles(file);
    await page.waitForFunction(()=>document.querySelector('h1').textContent==='Imported drums');
    await ready();
    assert.equal(await page.textContent('#channels'),'Mono');
    assert.equal(await page.textContent('#format'),'WAV');
    assert.ok(await page.locator('#art').evaluate(el => getComputedStyle(el).backgroundImage.includes('conic-gradient')));
    assert.equal(await page.textContent('#tempo'),'120');
    await page.click('#import');
    await page.click('#demo');
    await page.waitForFunction(()=>document.querySelector('h1').textContent==='After Hours');
    await ready();
    for (const trigger of ['#help','#shortcuts','#pattern-info','#timing','#export','#import']) {
      await page.click(trigger);
      await page.waitForSelector('dialog[open]');
      await page.keyboard.press('Escape');
    }
    await page.click('#import');
    await page.click('#dense-demo');
    await page.waitForFunction(()=>document.querySelector('h1').textContent==='Rush Hour');
    await ready();
    assert.equal(await page.textContent('#tempo'),'128');
    assert.equal(await page.textContent('#bars'),'12');
    assert.ok(await page.locator('.kick .hit').count() >= 1);
    await page.click('#export');
    const denseMix=await wav('download-mix',22.5);
    const denseStem=await wav('download-stem',22.5);
    const compareLevels = (mix,stem) => {
      assert.equal(mix.samples.length,2*stem.samples.length);
      let drums=0, original=0;
      for(let i=0;i<stem.samples.length;i++){
        drums+=stem.samples[i]**2;
        original+=(mix.samples[i*2]-stem.samples[i])**2;
      }
      return 10*Math.log10(drums/original);
    };
    const relative=compareLevels(denseMix,denseStem);
    console.log('Dense track at 75%',relative.toFixed(2),'dB relative drum RMS');
    assert.ok(relative > -14 && relative < -3);
    await page.click('#close');
    await range('#drum-volume','100');
    await page.click('#export');
    const loudMix=await wav('download-mix',22.5), loudStem=await wav('download-stem',22.5);
    const maxRelative=compareLevels(loudMix,loudStem);
    console.log('Dense track at 100%',maxRelative.toFixed(2),'dB relative drum RMS');
    assert.ok(Math.abs(maxRelative - relative - 5) < 0.03);
    await page.click('#close');
    const rendered = () => page.waitForSelector('#export:enabled');
    await page.click('#reset');
    await page.click('#hyper');
    await rendered();
    assert.equal(await page.textContent('#tempo'), '153.6');
    assert.equal(await page.textContent('#duration'), '0:19');
    assert.equal(await page.inputValue('#speed'), '120');
    assert.equal(await page.locator('.kick .step').count(), 32);
    assert.ok(await page.isHidden('.perc'));
    for (const id of ['.bass','#reroll','#bass-solo','#bass-level','#section-label']) assert.ok(await page.isVisible(id));
    assert.equal(await page.getAttribute('#hyper','aria-pressed'),'true');
    assert.equal(await page.getAttribute('#adaptive','aria-pressed'),'false');
    await page.click('#polyrhythm');
    await rendered();
    assert.equal(await page.textContent('#take'), 'Take 1');
    assert.equal(await page.textContent('#bass-val'), '75%');
    assert.equal(await page.textContent('#section-label'), 'Drop');
    assert.equal(await page.locator('.bass .step').count(), 32);
    assert.ok(await page.locator('#bass-notes .note').count() > 2);
    assert.ok(await page.isVisible('#bass-solo'));
    assert.equal(await page.getAttribute('#polyrhythm', 'aria-checked'), 'true');
    assert.equal(await page.locator('.perc .hit').count(), 3);
    // Inspect only the waveform, excluding the live playhead and hover overlay.
    const waveform = () => page.locator('#waveform').evaluate(canvas => canvas.toDataURL());
    const songWave = await waveform();
    await page.click('[data-mode=drums]');
    const drumWave = await waveform();
    assert.ok(drumWave !== songWave);
    await page.click('#bass-solo');
    const bassWave = await waveform();
    assert.ok(bassWave !== drumWave && bassWave !== songWave);
    await range('#bass-level','0');
    const silentWave = await waveform();
    assert.ok(silentWave !== bassWave);
    await range('#bass-level','75');
    assert.ok(await waveform() === bassWave);
    await page.click('[data-mode=enhanced]');
    assert.ok(await waveform() === songWave);
    await page.click('#export');
    const hyperMix = await wav('download-mix', 22.5 / 1.2);
    const hyperStem = await wav('download-stem', 22.5 / 1.2);
    const bass = await wav('download-bass', 22.5 / 1.2);
    const bed = await wav('download-bed', 22.5 / 1.2);
    assert.match(hyperStem.name, /Hyper 1\.20x - Take 1 - 3 over 4 - Drums/);
    assert.match(bed.name, /Song only/);
    assert.equal(hyperStem.samples.length, Math.round(denseStem.samples.length / 1.2));
    assert.equal(bass.channels, 1);
    assert.equal(bass.samples.length, hyperStem.samples.length);
    assert.equal(bed.channels, 2);
    assert.equal(bed.samples.length, hyperMix.samples.length);
    let error = 0;
    for (let i=0; i<bed.samples.length; i++) {
      const sum = bed.samples[i] + bass.samples[i>>1] + hyperStem.samples[i>>1];
      error = Math.max(error, Math.abs(sum - hyperMix.samples[i]));
    }
    assert.ok(error <= 2, 'Hyper stems are misaligned');
    const fastRelative = compareLevels(hyperMix, hyperStem);
    assert.ok(fastRelative > relative && fastRelative < -1);
    await page.click('#close');
    await page.keyboard.press('r');
    await rendered();
    assert.equal(await page.textContent('#take'), 'Take 2');
    await page.click('#export');
    const second = await wav('download-bass', 22.5 / 1.2);
    assert.match(second.name, /Take 2/);
    assert.ok(!second.raw.equals(bass.raw));
    await page.click('#close');
    for (let i = 0; i < 7; i++) await page.click('#reroll');
    await rendered();
    assert.equal(await page.textContent('#take'), 'Take 1');
    await page.click('.bass .isolate');
    await rendered();
    assert.ok(await page.isVisible('.bass.silent'));
    await page.click('#bass-solo');
    assert.ok(await waveform() === silentWave, 'Muted bass should show silence');
    await page.click('[data-mode=enhanced]');
    await page.click('#export');
    assert.match(await page.textContent('#export-warning'), /Bass will be silent/);
    await wav('download-bass', 22.5 / 1.2, true);
    const mutedMix = await wav('download-mix', 22.5 / 1.2);
    assert.ok(!hyperMix.raw.equals(mutedMix.raw));
    await page.click('#close');
    await page.click('.bass .isolate');
    await range('#bass-level','0');
    await rendered();
    assert.ok(await page.isVisible('.bass.silent'));
    await page.click('#export');
    const clean = await wav('download-mix',22.5/1.2);
    assert.ok(clean.raw.equals(mutedMix.raw), 'Bass mute and zero level disagree');
    await page.click('#close');
    await range('#bass-level','75');
    await rendered();
    await page.click('#export');
    const restored = await wav('download-mix',22.5/1.2);
    assert.ok(restored.raw.equals(hyperMix.raw));
    await page.click('#close');
    await page.selectOption('#ratio', '5');
    await range('#poly-level', '42');
    await rendered();
    assert.equal(await page.textContent('#poly-val'), '42%');
    assert.equal(await page.locator('.perc .hit').count(), 5);
    await page.click('.perc .isolate');
    await rendered();
    await page.click('#export');
    const mutedPerc = await wav('download-stem', 22.5 / 1.2);
    await page.click('#close');
    await page.click('#polyrhythm');
    await rendered();
    assert.ok(await page.isHidden('#poly-mix'));
    await page.click('#export');
    const noPerc = await wav('download-stem', 22.5 / 1.2);
    assert.ok(noPerc.raw.equals(mutedPerc.raw));
    assert.ok(!noPerc.raw.equals(hyperStem.raw));
    await page.click('#close');
    await page.click('#polyrhythm');
    await page.selectOption('#speed', '150');
    await rendered();
    assert.equal(await page.textContent('#duration'), '0:15');
    assert.equal(await page.textContent('#tempo'), '192');
    await page.click('#timing');
    await page.click('#three-beats');
    assert.ok(await page.isDisabled('#half-time'));
    await page.click('#triplets');
    await page.click('#timing-form [type=submit]');
    await rendered();
    assert.equal(await page.textContent('.meter'), '9/8');
    assert.equal(await page.locator('.hat .step').count(), 18);
    assert.equal(await page.textContent('#ratio option:checked'), '5:3');
    await page.selectOption('#ratio', '3');
    await rendered();
    assert.equal(await page.textContent('#ratio option:checked'), '4:3');
    assert.equal(await page.locator('.perc .step').count(), 4);
    await page.click('#timing');
    await page.click('#auto-timing');
    await page.click('#timeline');
    await rendered();
    const before = Number(await page.textContent('#bar'));
    // Observe Web Audio scheduling without changing the clocks or outputs.
    await page.evaluate(() => {
      const log = window.voiceTimes = [];
      const api = AudioBufferSourceNode.prototype;
      for (const method of ['start','stop']) {
        const real = api[method];
        api[method] = function (...args) {
          log.push([method, ...args]);
          return real.apply(this,args);
        };
      }
    });
    await page.click('#play');
    await page.waitForSelector('.perc .current');
    await page.waitForSelector('.bass .current');
    await page.keyboard.press('4');
    assert.equal(await page.getAttribute('#bass-solo','aria-pressed'), 'true');
    await page.click('#reroll');
    await rendered();
    // A zero bass fader should leave the live song and drum clocks alone.
    await range('#bass-level','0');
    assert.equal(await page.inputValue('#speed'), '150');
    await page.click('#adaptive');
    await rendered();
    assert.ok(await page.isHidden('#bass-solo'));
    assert.ok(await page.isHidden('.bass'));
    assert.equal(await page.getAttribute('[data-mode=enhanced]','aria-pressed'), 'true');
    assert.equal(await page.getAttribute('#play','aria-label'), 'Pause');
    const log = await page.evaluate(() => window.voiceTimes);
    const starts = log.filter(x => x[0] === 'start'), stops = log.filter(x => x[0] === 'stop');
    assert.equal(starts.length, 8); // Two three-voice takes, then Adaptive.
    assert.equal(stops.length, 6);
    const [, at, offset] = starts[0];
    for (const [i, speed] of [[3,1.5], [6,1]]) {
      const [, time, position] = starts[i];
      assert.ok(stops[i-1][1] > time, 'audio gap when switching arrangements');
      assert.ok(Math.abs(position*speed - (offset+time-at)*1.5) < 1/44100, 'song position drifted');
    }
    await page.click('#play');
    const after = Number(await page.textContent('#bar'));
    assert.ok(after >= before && after <= before + 1);
    assert.equal(await page.textContent('#tempo'), '128');
    assert.equal(await page.locator('.perc .step').count(), 3);
    assert.ok(await page.isHidden('#speed'));
    // Supersede a render in flight, then verify both the clock and audio.
    await page.click('#hyper');
    await page.selectOption('#speed', '135');
    await page.click('#adaptive');
    await page.click('#reset');
    await rendered();
    assert.equal(await page.getAttribute('#polyrhythm','aria-checked'), 'false');
    assert.equal(await page.inputValue('#speed'), '120');
    assert.equal(await page.textContent('#tempo'), '128');
    await page.click('#export');
    const reset = await wav('download-mix', 22.5);
    assert.ok(denseMix.raw.equals(reset.raw), 'reset left a stale song or drum part');
    await page.click('#close');
    console.log('Verified unified Hyper mode, synchronized stems, take recall, speed, polyrhythms and reset.');
    if(!offline) {
      await page.goto(url+'?demo=dense&mode=hyperpop&poly=3');
      await ready();
      assert.equal(await page.textContent('h1'),'Rush Hour');
      assert.equal(await page.textContent('#tempo'), '153.6');
      assert.equal(await page.getAttribute('#hyper','aria-pressed'), 'true');
      assert.equal(await page.getAttribute('#polyrhythm','aria-checked'), 'true');
      assert.equal(await page.inputValue('#bass-level'), '0');
      assert.ok(await page.isVisible('.bass.silent'));
      assert.equal(await page.getAttribute('.bass .isolate','aria-pressed'), 'true');
      await page.click('.bass .isolate');
      await rendered();
      assert.equal(await page.inputValue('#bass-level'), '75');
      assert.equal(await page.getAttribute('.bass .isolate','aria-pressed'), 'false');
      await page.goto(url+'?demo=dense&mode=hyper&bass=0&take=4');
      await ready();
      assert.equal(await page.inputValue('#bass-level'), '0');
      assert.equal(await page.textContent('#take'),'Take 4');
      await page.goto(url+'?demo=dense&mode=hyperloop&poly=5&take=8&chaos=100');
      await ready();
      assert.equal(await page.textContent('#take'),'Take 8');
      assert.equal(await page.inputValue('#bass-level'), '75');
      assert.equal(await page.locator('#chaos').count(),0);
      assert.equal(await page.getAttribute('#hyper','aria-pressed'), 'true');
      assert.ok(await page.isVisible('.bass'));
      assert.equal(await page.locator('.perc .step').count(),5);
    } else {
      await page.click('#hyper');
      await page.click('#polyrhythm');
      await rendered();
    }
    if (process.env.AUDIO_FIXTURES) {
      for(const file of process.env.AUDIO_FIXTURES.split(',')) {
        await page.setInputFiles('#file',file);
        await ready();
        assert.equal(await page.textContent('h1'),path.parse(file).name);
        console.log('Imported',file,'at',await page.textContent('#tempo'),'BPM');
      }
    }
    for (const [width,height] of [[1440,900],[1280,720],[912,768],[768,1024],[731,844],[414,896],[390,844],[320,656]]) {
      await page.setViewportSize({width,height});
      const fits = await page.evaluate(() => document.documentElement.scrollWidth===innerWidth &&
        [...document.querySelectorAll('header button, .instrument, .switcher, .deck, #speed, #polyrhythm, #ratio, #reroll, [data-style], #bass-level')].every(el=>el.getBoundingClientRect().right <= innerWidth));
      assert.ok(fits,'Horizontal overflow at '+width);
      const overlaps = await page.locator('.pattern-line:visible').evaluateAll(rows => rows.some(row =>
        row.querySelector('.steps').getBoundingClientRect().right > row.querySelector('.isolate').getBoundingClientRect().left));
      assert.ok(!overlaps, 'Mute button overlaps the pattern at '+width);
    }
    assert.deepEqual(errors,[]);
    assert.ok(requests.every(([method,target])=>method==='GET' &&
      (target.startsWith('blob:') || target.startsWith('data:') || (!offline&&target.startsWith(url)))), 'Unexpected network access');
    console.log(offline?'Offline':'Served', 'playback, controls, import, responsive layout, and WAVs passed.');
  } catch (error) {
    console.error('Browser diagnostics', errors, (await page.locator('body').innerText({timeout:1500})).slice(0,500));
    throw error;
  } finally { await context.close(); }
}

(async()=>{
  const executablePath = process.env.CHROMIUM || (fs.existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined);
  const browser = await chromium.launch({executablePath,headless:true});
  let server;
  try {
    let url=process.env.APP_URL;
    if(!url) {
      process.env.HOST='127.0.0.1';
      process.env.PORT='0';
      // Project sites on GitHub Pages live below /<repository>/.
      process.env.BASE_PATH='/autodrum/';
      server=(await import('../server.mjs')).app;
      if(!server.listening) await once(server,'listening');
      url='http://127.0.0.1:'+server.address().port+process.env.BASE_PATH;
    }
    await verify(browser,url);
    await verify(browser,null);
  } finally { server?.close(); await browser.close(); }
})().catch(e=>{ console.error(e); process.exitCode=1; });
