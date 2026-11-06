// The one public service on Railway: the web build from the shared image, and a same-origin proxy
// to the API over the private network. Railway's edge terminates TLS in front of it.
import { createServer, request } from 'node:http';
import { URL, fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const compress = promisify(gzip);

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain',
  '.map': 'application/json',
};

// Text shrinks to about a third; images and fonts are compressed already.
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest', '.txt', '.map']);

function privateHttp(name, value) {
  const url = new URL(value);
  if (url.protocol !== 'http:') throw new Error(`${name} must use private HTTP`);
  return url;
}

function acceptsGzip(header) {
  const encodings = new Map(
    String(header ?? '')
      .toLowerCase()
      .split(',')
      .map((entry) => {
        const [name, ...parameters] = entry.trim().split(';');
        const quality = parameters.map((value) => value.trim()).find((value) => value.startsWith('q='));
        return [name, quality === undefined ? 1 : Number(quality.slice(2))];
      }),
  );
  const quality = encodings.get('gzip') ?? encodings.get('*') ?? 0;
  return quality > 0 && quality <= 1;
}

export function startWeb({
  port = Number(process.env.PORT ?? 8080),
  apiUrl = process.env.API_INTERNAL_URL ?? 'http://api.railway.internal:3000',
  workerUrl = process.env.WORKER_INTERNAL_URL ?? 'http://worker.railway.internal:3001',
  root = '/srv/web',
} = {}) {
  const upstream = privateHttp('API_INTERNAL_URL', apiUrl);
  const worker = privateHttp('WORKER_INTERNAL_URL', workerUrl);

  // The image's files never change while it runs, so each is read and compressed once.
  const files = new Map();
  async function load(file) {
    const held = files.get(file);
    if (held) return held;
    const data = await readFile(file);
    const entry = { data, gzipped: COMPRESSIBLE.has(extname(file)) ? await compress(data) : null };
    files.set(file, entry);
    return entry;
  }

  function forward(res, target, options) {
    const proxy = request(target, options, (reply) => {
      reply.on('error', () => res.destroy());
      res.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(res);
    });
    proxy.on('error', () => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.writeHead(502);
      res.end();
    });
    return proxy;
  }

  return createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://web').pathname;
    // The worker's readiness, so an outside check sees a worker that is down or cannot reach the
    // database. Only this one path of it is reachable, and nothing the caller sent goes to it.
    if (pathname === '/worker/ready') {
      if (!['GET', 'HEAD'].includes(req.method)) {
        res.writeHead(405);
        res.end();
        return;
      }
      req.resume();
      forward(res, new URL('/ready', worker), { method: 'GET', headers: { host: worker.host } }).end();
      return;
    }
    if (/^\/(v1|webhooks|public|q|health|ready)(\/|$)/.test(pathname)) {
      const proxy = forward(res, new URL(pathname + new URL(req.url ?? '/', 'http://web').search, upstream), {
        method: req.method,
        headers: { ...req.headers, host: upstream.host },
      });
      req.on('error', () => proxy.destroy());
      req.pipe(proxy);
      return;
    }
    void (async () => {
      if (!['GET', 'HEAD'].includes(req.method)) {
        res.writeHead(405);
        res.end();
        return;
      }
      const path = resolve(root, '.' + decodeURIComponent(pathname));
      if (!path.startsWith(root + '/') && path !== root) {
        res.writeHead(400);
        res.end();
        return;
      }
      let file = path;
      let entry;
      try {
        entry = await load(file);
      } catch {
        file = root + '/index.html';
        entry = await load(file);
      }
      const zipped = entry.gzipped && acceptsGzip(req.headers['accept-encoding']);
      const body = zipped ? entry.gzipped : entry.data;
      // Vite names each file under /assets/ by its content, so it can be kept for ever. The page
      // itself is asked for again each time, so a new release is seen at once.
      const hashed = file.startsWith(root + '/assets/');
      res.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'content-length': body.length,
        'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
        ...(entry.gzipped ? { vary: 'accept-encoding' } : {}),
        ...(zipped ? { 'content-encoding': 'gzip' } : {}),
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    })().catch(() => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.writeHead(400);
      res.end();
    });
  }).listen(port, '0.0.0.0');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = startWeb();
  // A deploy stops the old process with SIGTERM: finish the requests in hand, then exit.
  process.once('SIGTERM', () => server.close(() => process.exit(0)));
}
