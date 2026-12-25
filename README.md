# AutoDrum

Load a song, listen to the added snare, kick and closed hi-hat, and export an enhanced mix or a synchronized drum track. Audio analysis, playback and WAV rendering run in the browser. There is no account, upload endpoint, remote inference service or persistent project storage.

## Try it

Open the standalone `AutoDrum.html` in a modern browser, or run `npm start` from the source folder with Node.js 22.8 or later. Visit [the local studio](http://localhost:3000/). The server only serves static assets from `docs/`. No installation is needed to serve it. To limit the server to your computer, use `HOST=127.0.0.1 npm start` on macOS or Linux.

- Press Space to play. Switch among **Original**, **Enhanced** and **Drums only** with 1, 2 and 3.
- Under **Import audio**, try **Rush Hour** for a dense dance mix or **After Hours** for a sparse funk recording. Add `?demo=dense` to the studio URL to start on Rush Hour.
- Drop a mono or stereo WAV, MP3 or FLAC anywhere. Browser codec support determines what else will open. Each new file starts at the default mix.
- Use **Drum volume** to change the added part. The default 75% matches local attack levels. At 100% the drums are about 5 dB louder relative to the song. The speaker slider by the transport affects listening only.
- Use **Intensity** for more or fewer hits. The speaker in each drum row mutes that added instrument in playback and exports. **Reset** restores the drum settings.
- If the part feels slightly early or late, open **Timing** and try **−10** or **+10**. Those buttons move a tracked part in 10 ms increments while keeping its local tempo changes. To set a fixed tempo, enter a BPM or pause on a downbeat and set it as beat one. **Use detected** restores the automatic result.
- Use **Triplet subdivisions** for three steps per beat and **Half-time snare** for a backbeat on beat three. The grid labels describe four groups of four steps (4/4) or four groups of three (12/8). A snare pattern can cross the displayed bar boundaries.
- Save either WAV before reloading or changing tracks. Both downloads use the full decoded timeline at 44.1 kHz, 16-bit PCM, including leading silence. The mix retains the input channel count. The drums are mono. Both share the same safety gain. MP3 decoder padding can differ between programs.

## How the drums fit

The worker measures energy in roughly 5 ms frames. Onset timing, spectral flatness, bass sustain and short-window RMS help distinguish attacks from held notes. Autocorrelation proposes tempos between 60 and 200 BPM. A finer search checks how the whole recording lines up, including the placement of kicks, backbeats and subdivisions.

For longer recordings, a second pass measures bass and treble attacks independently. It tests how often each sound recurs over one to four beats. This helps reject a loud vocal rhythm that competes with the drums. Dynamic programming finds a sequence of beats that follows local accents and allows a sudden shift at an edit. When the global grid already fits a steady recording, AutoDrum keeps it. On a tracked recording, the BPM readout is an estimate for the song. The waveform, bar controls and rendered drums use individual beat times.

AutoDrum checks for snare accents every two or three beats and for straight or triplet pickups. Runs of aligned attacks distinguish rhythmic sections from spoken intros and breaks. The generator checks each instrument separately. A missing downbeat gets a full kick. Where there is already a heavy kick, a short attack adds definition without a second low tail. Strong snares are left clear. Weak hits receive time-aligned support. When backbeats are occupied, the generator scores nearby gaps for a snare response and pickups.

The first 40 ms of each sample are level-matched to nearby attacks and the local mix. A short, stereo-linked gain envelope trims isolated peaks on the added drums. The player and WAV encoder then use a common safety gain across listening modes. Switching from Original to Enhanced preserves the level of the original recording. Both exports use the same sample positions, even at the ends of breaks.

This is an experimental detector for mixed recordings. It estimates percussion without isolating the kit. Unusual meters, large tempo changes, quiet brush work, distorted vocals and prominent cymbals can still mislead it. A long song requires enough memory for the decoded audio buffers. Audio stays local, and the source distribution uses only the bundled demos and generated test signals.

## GitHub Pages

The studio runs directly from `docs/`. In **Settings → Pages**, select **Deploy from a branch**, choose **main** and **/docs**, then save. Push changes to that directory to update the live site. No build command, credentials or backend are needed by the site.

All asset URLs are relative to the project path. To check a project site locally on macOS or Linux, run `BASE_PATH=/autodrum/ npm start` and visit [the project path](http://localhost:3000/autodrum/). For a different repository name, replace `autodrum` in both places.

## Build and test

Use Node 24 for the same environment as development. Install development tools with `npm ci`.

- `npm test` exercises fractional tempos, live tempo drift, time shifts at edits, triplet subdivisions, repeating three-beat accents, loud drum breaks, downbeat coverage, snare collisions, manual nudges and peak control. The test fixtures have known hit times.
- `npm run build` writes `dist/AutoDrum.html`, including the worker, audio, artwork, fonts and font licenses.
- `npm run test:browser` checks the Pages-style project path and self-contained version using Playwright. Set `APP_URL` to the deployed site URL with a trailing slash to check a live deployment. It uses system Chromium at `/usr/bin/chromium` if present. Otherwise set `CHROMIUM` to a Chromium executable or install the Playwright browser with `npx playwright install chromium`. The offline check disables networking before loading the HTML in memory.
- For an additional private import check, set `AUDIO_FIXTURES` to a comma-separated list of absolute audio paths before running the browser suite. Files are read through the browser’s file picker.

## Assets

The original demo recordings and one-shot sources were generated with Sound for AutoDrum. The drum samples were trimmed, filtered, faded and level-matched. The code derives the short kick attack from these sounds. The typography uses Manrope, Space Grotesk and IBM Plex Mono, with their OFL licenses in `docs/assets/`.
