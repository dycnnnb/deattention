import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const base = new URL('./', import.meta.url);
const pages = new Set(['index.html', 'styles.css', 'app.js', 'icons.js', 'mark.svg']);
const mime = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  svg: 'image/svg+xml', mp4: 'video/mp4', webp: 'image/webp',
};

export function byteRange(header, length) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2]) || !length) return null;
  const end = match[1] ? (match[2] ? Math.min(Number(match[2]), length - 1) : length - 1) : length - 1;
  const start = match[1] ? Number(match[1]) : Math.max(0, length - Number(match[2]));
  return Number.isSafeInteger(start) && end >= start ? { start, end } : null;
}

const server = createServer(async (req, res) => {
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  let path;
  try {
    path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(1) || 'index.html';
  } catch {
    res.writeHead(400).end();
    return;
  }
  const asset = /^media\/(video-\d+-gaze\.mp4|poster-\d+\.webp)$/.test(path);
  if (!pages.has(path) && !asset) {
    res.writeHead(404).end();
    return;
  }
  const file = fileURLToPath(new URL(path, base));
  const stats = await stat(file).catch(() => null);
  if (!stats?.isFile()) {
    res.writeHead(404).end();
    return;
  }
  const headers = {
    'Content-Type': mime[path.split('.').at(-1)],
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': asset ? 'private, max-age=3600' : 'no-cache',
  };
  const range = req.headers.range ? byteRange(req.headers.range, stats.size) : null;
  if (req.headers.range && !range) {
    res.writeHead(416, { 'Content-Range': `bytes */${stats.size}` }).end();
    return;
  }
  if (range) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${stats.size}`;
  headers['Content-Length'] = range ? range.end - range.start + 1 : stats.size;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD') res.end();
  else {
    const stream = createReadStream(file, range ?? undefined);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }
});

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 4173);
  server.listen(port, host, () => console.log(`DeAttention: http://${host}:${server.address().port}`));
}
