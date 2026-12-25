// The one public service on Railway: the web build from the shared image, and a same-origin proxy
// to the API over the private network. Railway's edge terminates TLS in front of it.
//
// It answers two sets of addresses. The website's address (WEBSITE_ADDRESS) gets the public website
// written at build time (/srv/site): no sign-in, and only its form route and public read reach the
// API. Every other address gets the app. The website's list of old customer-link paths, which pass
// to the old app, is the build's own `_routes.json`.
import { Buffer } from 'node:buffer';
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

// A visitor the website must not place in a test: a search engine, a link preview, a monitor or a script.
// It is shown the standard page, tagged with nothing and given no cookie.
const BOT =
  /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|mediapartners|google|bing|yandex|baidu|duckduck|headless|lighthouse|pingdom|uptime|monitor|curl|wget|python|httpclient|go-http|java\/|axios|node-fetch|okhttp|libwww|scrapy|^$/i;
const PAGE_VERSIONS = ['standard', 'price-first'];
const VERSION_COOKIE_DAYS = 90;
// The tag a tested page carries (`seo/layout.ts`): empty on the standard page, which the service fills in
// only for a visitor it placed in a running test.
const VERSION_TAG = '<meta name="hs-page-version" content="">';
const cookieOf = (header, name) => {
  for (const part of String(header ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=');
  }
  return undefined;
};

export function startWeb({
  port = Number(process.env.PORT ?? 8080),
  apiUrl = process.env.API_INTERNAL_URL ?? 'http://api.railway.internal:3000',
  workerUrl = process.env.WORKER_INTERNAL_URL ?? 'http://worker.railway.internal:3001',
  root = '/srv/web',
  siteRoot = '/srv/site',
  websiteHost = process.env.WEBSITE_ADDRESS ?? '',
  // How long the answer of "which page tests run" is kept before the API is asked again.
  testsTtlMs = 60_000,
  random = Math.random,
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

  // Which website page tests run, as the API's public read says. Unreadable counts as none running, so
  // every visitor is shown the standard page.
  let testsRead = { at: -Infinity, tests: {} };
  function readTests(path) {
    return new Promise((done) => {
      const call = request(
        new URL(path, upstream),
        { method: 'GET', headers: { host: upstream.host }, timeout: 2000 },
        (reply) => {
          const chunks = [];
          reply.on('data', (chunk) => chunks.push(chunk));
          reply.on('error', () => done({}));
          reply.on('end', () => {
            try {
              done(
                reply.statusCode === 200
                  ? (JSON.parse(Buffer.concat(chunks).toString('utf8')).tests ?? {})
                  : {},
              );
            } catch {
              done({});
            }
          });
        },
      );
      call.on('timeout', () => call.destroy());
      call.on('error', () => done({}));
      call.end();
    });
  }
  async function runningTests(path) {
    if (Date.now() - testsRead.at >= testsTtlMs) {
      // Marked as read before the answer arrives, so a busy page does not start one read per request.
      testsRead = { at: Date.now(), tests: testsRead.tests };
      testsRead = { at: Date.now(), tests: await readTests(path) };
    }
    return testsRead.tests;
  }

  /**
   * The version of a tested page this visitor is shown, with the cookie that keeps it. A visitor in no
   * test (the test is off or stopped, the visitor is a bot, or their browser asks not to be tracked) gets
   * the standard page with no tag and no cookie; a running test keeps the version a visitor first drew,
   * and a locked one shows everyone the page it was locked to.
   */
  async function versionFor(req, test, pageTests) {
    const entry = (await runningTests(pageTests.read))[test];
    if (!entry) return null;
    const untracked = req.headers['sec-gpc'] === '1' || req.headers.dnt === '1';
    if (BOT.test(String(req.headers['user-agent'] ?? ''))) return null;
    if (entry.state === 'locked')
      return PAGE_VERSIONS.includes(entry.lockedTo) ? { version: entry.lockedTo, cookie: null } : null;
    if (untracked) return null;
    const name = `hs_pt_${test}`;
    const kept = cookieOf(req.headers.cookie, name);
    if (PAGE_VERSIONS.includes(kept)) return { version: kept, cookie: null };
    const version = random() * 100 < entry.share ? 'price-first' : 'standard';
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    return {
      version,
      cookie: `${name}=${version}; Max-Age=${VERSION_COOKIE_DAYS * 86400}; Path=/; SameSite=Lax${secure}`,
    };
  }

  // The standard page tagged for a visitor placed in a test, held like any other file.
  async function loadTagged(file, token) {
    const key = `${file}#${token}`;
    const held = files.get(key);
    if (held) return held;
    const raw = (await load(file)).data.toString('utf8');
    const data = Buffer.from(
      raw.replace(VERSION_TAG, VERSION_TAG.replace('content=""', `content="${token}"`)),
    );
    const entry = { data, gzipped: await compress(data) };
    files.set(key, entry);
    return entry;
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
    const {
      legacyOrigin,
      passthrough,
      redirects,
      api,
      // A build from before page tests has none.
      pageTests = { read: '', variants: '_v', pages: {} },
      // A build that wrote no offer into its pages has none.
      offerClose,
    } = await routes();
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
    // The built versions are for the service to send in a page's place, never at an address of their own.
    const variants = `${base}/${pageTests.variants}`;
    const test = pageTests.pages[bare];
    let placed = null;
    if (test) placed = await versionFor(req, test, pageTests);
    // A page built with an offer is sent in its no-offer version once the offer's advertised close has
    // passed, so it never shows the offer after the close, with or without a new deploy. The page is
    // named by its folder, so `/nottingham/index.html` is the same page as `/nottingham`. It is read from
    // the resolved file path, so an encoded or repeated-slash address is the page it serves.
    const offerPage = wanted.slice(base.length).replace(/\/index\.html$/, '') || '/';
    const carriesOffer = offerClose !== undefined && offerClose.pages.includes(offerPage);
    const closed = carriesOffer && Date.now() >= Date.parse(offerClose.endsAt);
    // A page is a folder's index.html; `_routes.json` is the service's own and is never served.
    for (const candidate of [wanted, wanted + '/index.html']) {
      if (
        candidate === base + '/_routes.json' ||
        candidate === variants ||
        candidate.startsWith(variants + '/')
      )
        continue;
      if (closed && candidate.endsWith('/index.html')) {
        // Never falls back to the page as built: that is the one that carries the ended offer.
        const version = placed?.version === 'price-first' ? 'price-first' : 'standard';
        const noOffer = `${variants}/${offerClose.folder}/${version}${offerPage === '/' ? '' : offerPage}/index.html`;
        try {
          entry =
            placed && version === 'standard'
              ? await loadTagged(noOffer, `${test}-standard`)
              : await load(noOffer);
        } catch {
          res.writeHead(503, { 'cache-control': 'no-store' });
          res.end();
          return;
        }
        file = candidate;
        break;
      }
      if (placed && candidate.endsWith('/index.html')) {
        try {
          const token = `${test}-${placed.version}`;
          entry =
            placed.version === 'price-first'
              ? await load(`${variants}/price-first${bare === '/' ? '' : bare}/index.html`)
              : await loadTagged(candidate, token);
          file = candidate;
          break;
        } catch {
          placed = null;
        }
      }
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
      // A page that differs by visitor is never kept for the next one.
      // A page that carries an offer is never kept past the offer's close, by a browser or a shared cache.
      'cache-control': placed
        ? 'private, no-store'
        : status === 200
          ? `public, max-age=${carriesOffer && !closed ? Math.max(0, Math.min(300, Math.floor((Date.parse(offerClose.endsAt) - Date.now()) / 1000))) : 300}`
          : 'no-cache',
      ...(entry.gzipped ? { vary: placed ? 'accept-encoding, cookie' : 'accept-encoding' } : {}),
      ...(placed?.cookie ? { 'set-cookie': placed.cookie } : {}),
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
