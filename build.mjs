// Bundle the same source into a drop-in, double-clickable HTML file.
// There are no requests to localhost or to a CDN in the portable version.
import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const asset = async file => (await readFile('docs/assets/' + file)).toString('base64');
const script = async (entry, format) => {
  const result = await build({ entryPoints: ['docs/src/' + entry + '.js'], bundle: true,
    format, write: false, platform: 'browser', target: 'es2022', minify: true });
  return result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
};
const [source, styles, main, worker] = await Promise.all([
  readFile('docs/index.html','utf8'), readFile('docs/style.css','utf8'),
  script('main','esm'), script('worker','iife')
]);
let html = source.replace('<link rel="stylesheet" href="style.css">', () => '<style>' + styles + '</style>');
for (const [_, file] of html.matchAll(/"assets\/([-a-z0-9.]+)"/g)) {
  const mime = file.endsWith('.svg') ? 'image/svg+xml' : 'font/woff2';
  html = html.replaceAll('"assets/' + file + '"', '"data:' + mime + ';base64,' + await asset(file) + '"');
}
const payloads = [];
for (const file of ['snare.wav','kick.wav','hat.wav','after-hours.flac','rush-hour.mp3']) {
  payloads.push('<script type="application/octet-stream" id="sound-' + file + '">' + await asset(file) + '</script>');
}
for (const face of ['ibm-plex-mono','variable-manrope','variable-space-grotesk']) {
  const license = await readFile('docs/assets/fontsource-' + face + '.txt','utf8');
  payloads.push('<script type="text/plain" data-license="' + face + '">' + license + '</script>');
}
html = html.replace('<script type="module" src="src/main.js"></script>', () => [
  ...payloads,
  '<script type="text/plain" id="processing-worker">' + worker + '</script>',
  '<script type="module">' + main + '</script>'
].join('\n'));
await mkdir('dist', { recursive:true });
await writeFile('dist/AutoDrum.html', html);
console.log('Built dist/AutoDrum.html (' + (Buffer.byteLength(html) / 1048576).toFixed(2) + ' MiB)');
