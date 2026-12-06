// The one public service on Railway: the web build from the shared image, and a same-origin proxy
// to the API over the private network. Railway's edge terminates TLS in front of it.
//
// It answers two sets of addresses. The website's address (WEBSITE_ADDRESS) gets the public website
// written at build time (/srv/site): no sign-in, and only its form route and public read reach the
// API. Every other address gets the app. The website's list of old customer-link paths, which pass
// to the old app, is the build's own `_routes.json`.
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
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.map': 'application/json',
};

// Text shrinks to about a third; images and fonts are compressed already.
const COMPRESSIBLE = new Set([
  '.html',
  '.js',
  '.css',
  '.svg',
  '.json',
  '.webmanifest',
  '.txt',
  '.xml',
  '.map',
]);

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
  siteRoot = '/srv/site',
  websiteHost = process.env.WEBSITE_ADDRESS ?? '',
} = {}) {
  const siteHost = websiteHost.trim().toLowerCase();
  const upstream = privateHttp('API_INTERNAL_URL', apiUrl);
  const worker = privateHttp('WORKER_INTERNAL_URL', workerUrl);

  // Open live streams from the API: they never end by themselves, so a deploy's close ends them.
  const streams = new Set();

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
      if (String(reply.headers['content-type'] ?? '').startsWith('text/event-stream')) {
        streams.add(res);
        res.on('close', () => streams.delete(res));
      }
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

  let siteRoutes;
  async function routes() {
    siteRoutes ??= JSON.parse((await readFile(resolve(siteRoot, '_routes.json'))).toString('utf8'));
    return siteRoutes;
  }
  // `/q` is under `/q/x` and equal to `/q`, never `/quote`.
  const under = (pathname, prefix) => pathname === prefix || pathname.startsWith(prefix + '/');

  function redirect(res, status, location) {
    res.writeHead(status, { location, 'cache-control': 'public, max-age=300' });
    res.end();
  }

  /** The website: old links to the old app, a few forwards, the form route to the API, the pages. */
  async function website(req, res, pathname, search) {
    const { legacyOrigin, passthrough, redirects, api } = await routes();
    if (api.some((prefix) => pathname.startsWith(prefix))) {
      const proxy = forward(res, new URL(pathname + search, upstream), {
        method: req.method,
        headers: { ...req.headers, host: upstream.host },
      });
      req.on('error', () => proxy.destroy());
      req.pipe(proxy);
      return;
    }
    const bare = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
    if (passthrough.some((prefix) => under(bare, prefix))) {
      req.resume();
      // A page view moves for good; anything else keeps its method and body.
      redirect(res, ['GET', 'HEAD'].includes(req.method) ? 301 : 308, legacyOrigin + pathname + search);
      return;
    }
    const forwarded = redirects.find((r) => (r.prefix ? under(bare, r.from) : bare === r.from));
    if (forwarded) {
      req.resume();
      redirect(res, 301, forwarded.to);
      return;
    }
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405);
      res.end();
      return;
    }
    const base = resolve(siteRoot);
    const wanted = resolve(base, '.' + decodeURIComponent(pathname));
    if (!wanted.startsWith(base + '/') && wanted !== base) {
      res.writeHead(400);
      res.end();
      return;
    }
    let file = wanted;
    let status = 200;
    let entry;
    // A page is a folder's index.html; `_routes.json` is the service's own and is never served.
    for (const candidate of [wanted, wanted + '/index.html']) {
      if (candidate === base + '/_routes.json') continue;
      try {
        entry = await load(candidate);
        file = candidate;
        break;
      } catch {
        // try the next
      }
    }
    if (!entry) {
      file = base + '/404.html';
      entry = await load(file);
      status = 404;
    }
    const zipped = entry.gzipped && acceptsGzip(req.headers['accept-encoding']);
    const body = zipped ? entry.gzipped : entry.data;
    res.writeHead(status, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'content-length': body.length,
      'cache-control': status === 200 ? 'public, max-age=300' : 'no-cache',
      ...(entry.gzipped ? { vary: 'accept-encoding' } : {}),
      ...(zipped ? { 'content-encoding': 'gzip' } : {}),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://web').pathname;
    const requested = new URL(req.url ?? '/', 'http://web');
    const host = String(req.headers.host ?? '')
      .split(':')[0]
      .toLowerCase();
    // The health checks and the worker's readiness are for the service, whatever address asks.
    if (siteHost && host === siteHost && !/^\/(ready|health|worker\/ready)$/.test(pathname)) {
      website(req, res, pathname, requested.search).catch(() => {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        res.writeHead(400);
        res.end();
      });
      return;
    }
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
  return Object.assign(server, { endStreams: () => streams.forEach((stream) => stream.end()) });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = startWeb();
  // A deploy stops the old process with SIGTERM: finish the requests in hand, then exit.
  process.once('SIGTERM', () => {
    server.endStreams();
    server.close(() => process.exit(0));
  });
}
