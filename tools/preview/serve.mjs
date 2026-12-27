// Serves the built preview (tools/preview/dist) and nothing else. It binds only to the address and port
// the captain's preview uses; the command line takes no host or port, so it cannot be pointed elsewhere.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';

export const PREVIEW_HOST = '100.101.177.1';
export const PREVIEW_PORT = 4291;
const FORBIDDEN_PORTS = new Set([5173, 4273]);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
};

// The preview calls no API: the page may load only its own files, so a screen that tries a network
// request fails in the browser instead of reaching out.
const CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; frame-src 'self'; form-action 'none'";

export function createServer(dir) {
  const root = path.resolve(dir);
  return http.createServer((req, res) => {
    const headers = { 'content-security-policy': CSP, 'x-content-type-options': 'nosniff' };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...headers, allow: 'GET, HEAD' }).end();
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    } catch {
      res.writeHead(400, headers).end();
      return;
    }
    let file = path.join(root, pathname.endsWith('/') ? `${pathname}index.html` : pathname);
    if (file !== root && !file.startsWith(root + path.sep)) {
      res.writeHead(403, headers).end();
      return;
    }
    fs.stat(file, (err, stat) => {
      if (err || !stat.isFile()) {
        res.writeHead(404, headers).end('Not found');
        return;
      }
      res.writeHead(200, {
        ...headers,
        'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
        'content-length': stat.size,
        'cache-control': 'no-cache',
      });
      if (req.method === 'HEAD') res.end();
      else fs.createReadStream(file).pipe(res);
    });
  });
}

export function listen(dir, { host = PREVIEW_HOST, port = PREVIEW_PORT } = {}) {
  if (FORBIDDEN_PORTS.has(port)) throw new Error(`port ${port} belongs to another server`);
  if (host === '0.0.0.0' || host === '::') throw new Error('the preview binds to one address only');
  const server = createServer(dir);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = process.env.PREVIEW_DIST ?? fileURLToPath(new URL('./dist', import.meta.url));
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    console.error('No build found: run pnpm preview:build first.');
    process.exit(1);
  }
  await listen(dist);
  console.log(`Revision 15 preview at http://${PREVIEW_HOST}:${PREVIEW_PORT}/`);
}
