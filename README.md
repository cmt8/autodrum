# AutoDrum

[Open AutoDrum](https://cmt8.github.io/autodrum/) · [Try Hyperpop with 3:4 percussion](https://cmt8.github.io/autodrum/?demo=dense&mode=hyperpop&poly=3)

Load a song, add drums and export an enhanced mix or a synchronized drum track. Analysis, playback and WAV rendering run in the browser. Your recording stays on your device.

## Try it

Open the [studio](https://cmt8.github.io/autodrum/) in a modern browser. For offline use, build and open `dist/AutoDrum.html`.

- Press Space to play. Switch among **Original**, **Enhanced** and **Drums only** with 1, 2 and 3. All three play at the selected speed so you can compare the same passage.
- Under **Import audio**, try [Rush Hour](https://cmt8.github.io/autodrum/?demo=dense) for a dense dance mix or **After Hours** for a sparse funk recording.
- Drop a mono or stereo WAV, MP3 or FLAC anywhere. Browser codec support determines what else will open. New imports keep the selected drum mode, speed and polyrhythm, and reset the levels, mutes and timing.

## Choose a part

**Adaptive** keeps the song at its original speed. It fills missing downbeats, supports weaker hits and looks for space around strong snares.

**Hyperpop** speeds the recording up and raises its pitch. Start at 1.20× or choose 1.05× to 1.50×. The kit adds driven kicks, pitched snare chops and bursts of fast hats. Switch modes during playback to keep your place in the song.

**Polyrhythm** works with either mode. In four-beat bars, choose three or five percussion hits across the four beats. In three-beat bars, choose four or five. The gold **Perc** row has its own level and mute. The hits follow the measured beat intervals, so they can fall between the other rows’ steps.

## Adjust and export

- Use **Drum volume** to change the added part. The default 75% matches local attack levels. At 100% the drums are about 5 dB louder relative to the song. The speaker slider by the transport affects listening only.
- Use **Intensity** for more or fewer hits. The speaker in each drum row mutes that added instrument in playback and exports. **Reset** restores Adaptive, disables polyrhythm and resets the drum mix. Timing has a separate reset.
- Open **Timing** and use **−10** or **+10** to move the detected part in 10 ms increments while keeping local tempo changes. To set a fixed grid, enter a BPM or pause on a downbeat and set it as beat one. **Use detected** restores automatic timing. BPM and time values reflect the selected playback speed.
- **Three beats per bar** changes the meter. **Triplet subdivisions** changes the spacing inside each beat. Together they give 9/8. In four-beat bars, use **Half-time snare** for a backbeat on beat three.
- Save either WAV before reloading or changing tracks. Both downloads use the selected speed and start at zero, including any leading silence. They share a safety gain and use 44.1 kHz, 16-bit PCM. The mix retains the input channel count. The drums are mono. MP3 decoder padding can differ between programs.

## How the drums fit

The worker measures energy in roughly 5 ms frames. Onset timing, spectral flatness, bass sustain and short-window RMS help distinguish attacks from held notes. Autocorrelation proposes tempos between 60 and 200 BPM. A finer search checks how the whole recording lines up, including the placement of kicks, backbeats and subdivisions.

For longer recordings, a second pass measures bass and treble attacks independently. It tests how often each sound recurs over one to four beats. In dense passages the body of a kick can help distinguish it from a loud offbeat hat. Dynamic programming follows the local pulse through drift, edits and sustained tempo changes. A steady section uses neighboring beats to reject isolated timing errors. On a tracked recording, the BPM readout is an estimate for the song. The waveform, bar controls and rendered drums use individual beat times.

When drums are hard to find, AutoDrum checks for recurring pitched attacks using spectral flux. It follows small timing variations in the notes, looks for three- or four-beat accents in the lower register and leaves space outside rhythmic passages. If a recording has several plausible interpretations, **Timing** lets you set the grouping and downbeat yourself.

AutoDrum checks for snare accents every two or three beats and for straight or triplet pickups. Runs of aligned attacks distinguish rhythmic sections from spoken intros and breaks. The generator checks each instrument separately. A missing downbeat gets a full kick. Where there is already a heavy kick, a short attack adds definition without a second low tail. Strong snares are left clear. Weak hits receive time-aligned support. When backbeats are occupied, the generator scores nearby gaps for a snare response and pickups.

The first 40 ms of each sample are level-matched to nearby attacks and the local mix. A short, stereo-linked gain envelope trims isolated peaks on the added drums. The player and WAV encoder use a common safety gain across listening modes. Hyperpop uses a windowed-sinc resampler for the song and schedules the new kit on the shortened timeline. This keeps both WAVs aligned and lets the drum samples keep their own pitch.

This is an experimental detector for mixed recordings. It estimates percussion without isolating the kit. Unusual meters, large tempo changes, quiet brush work, distorted vocals and prominent cymbals can still mislead it. A long song requires enough memory for the decoded audio buffers. Audio stays local, and the source distribution uses only the bundled demos and generated test signals.

## GitHub Pages

GitHub Pages serves the root of the `gh-pages` branch. Each release contains the exact contents of `docs/` from `main`. The app needs no backend or build step.

To update the live site, test your changes, commit them and push `main` to `origin`. Then run `npm run deploy` from that commit. The command publishes the committed site files to `gh-pages` without switching branches or force-pushing. Check the [Pages deployment](https://github.com/cmt8/autodrum/actions) before sharing the update.

## Build and test

Run `npm start` with Node.js 22.8 or later to visit [the local studio](http://localhost:3000/). The server only serves static assets from `docs/` and does not require dependencies. To reproduce the Pages project path on your computer, run `HOST=127.0.0.1 BASE_PATH=/autodrum/ npm start` on macOS or Linux and visit [the project path](http://localhost:3000/autodrum/).

Use Node 24 for the same environment as development. Install the build and test tools with `npm ci`.

- `npm test` exercises tempo changes, shuffles, drumless passages, strong snare protection, three-beat accents, drum modes, independent cross rhythms, timing nudges, resampling and synchronized WAV exports. The test fixtures have known hit times.
- `npm run build` writes `dist/AutoDrum.html`, including the worker, audio, artwork, fonts and font licenses.
- `npm run test:browser` checks the Pages-style project path and self-contained version using Playwright. Set `APP_URL` to the deployed site URL with a trailing slash to check a live deployment. It uses system Chromium at `/usr/bin/chromium` if present. Otherwise set `CHROMIUM` to a Chromium executable or install the Playwright browser with `npx playwright install chromium`. The offline check disables networking before loading the HTML in memory.
- For an additional private import check, set `AUDIO_FIXTURES` to a comma-separated list of absolute audio paths before running the browser suite. Files are read through the browser’s file picker.

## Assets

The original demo recordings and one-shot sources were generated with Sound for AutoDrum. The drum samples were trimmed, filtered, faded and level-matched. The code derives new kit sounds from those samples and synthesizes the short percussion tones. The typography uses Manrope, Space Grotesk and IBM Plex Mono, with their OFL licenses in `docs/assets/`.
