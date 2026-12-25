import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

const root = new URL('./docs/', import.meta.url);
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.flac': 'audio/flac', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};
const port = Number(process.env.PORT || process.argv[2] || 3000);
const host = process.env.HOST || '0.0.0.0';
const basePath = process.env.BASE_PATH || '/';
if (!/^\/(?:[a-zA-Z0-9_-]+\/)*$/.test(basePath)) {
  throw new Error('BASE_PATH must be a directory path such as /autodrum/');
}

export const app = createServer(async (req, res) => {
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  try {
    let path = new URL(req.url, 'http://local').pathname;
    if (!path.startsWith(basePath)) throw new Error();
    path = path.slice(basePath.length - 1);
    if (path === '/') path = '/index.html';
    if (!/^\/(?:index\.html|style\.css|(?:assets|src)\/[a-zA-Z0-9._-]+)$/.test(path)) throw new Error();
    const mime = types[extname(path)];
    if (!mime) throw new Error();
    const data = await readFile(new URL('.' + path, root));
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': data.length,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-cache'
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch { res.writeHead(404).end(); }
});

app.listen(port, host, () => console.log('AutoDrum ready at http://' + host + ':' + app.address().port + basePath));
