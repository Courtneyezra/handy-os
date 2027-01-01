// The one public service on Railway: the web build from the shared image, and a same-origin proxy
// to the API over the private network. Railway's edge terminates TLS in front of it.
//
// It answers two sets of addresses. The website's address (WEBSITE_ADDRESS) gets the public website
// written at build time (/srv/site): no sign-in, and only its form route and public read reach the
// API. Every other address gets the app. The website's list of old customer-link paths, which pass
// to the old app, is the build's own `_routes.json`.
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { createServer, request } from 'node:http';
import { URL, fileURLToPath, pathToFileURL } from 'node:url';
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
  // How long the published page records are kept before the API is asked again. The last answer that
  // came back is kept for ever, so the API being down never takes a published page away.
  recordsTtlMs = 60_000,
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

  // An answer of the API's public reads as JSON, or null when it did not answer 200 with JSON.
  function readJson(path) {
    return new Promise((done) => {
      const call = request(
        new URL(path, upstream),
        { method: 'GET', headers: { host: upstream.host }, timeout: 2000 },
        (reply) => {
          const chunks = [];
          reply.on('data', (chunk) => chunks.push(chunk));
          reply.on('error', () => done(null));
          reply.on('end', () => {
            try {
              done(reply.statusCode === 200 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null);
            } catch {
              done(null);
            }
          });
        },
      );
      call.on('timeout', () => call.destroy());
      call.on('error', () => done(null));
      call.end();
    });
  }
  // Which website page tests run, as the API's public read says. Unreadable counts as none running, so
  // every visitor is shown the standard page.
  // `gen` is the test generation the read belongs to: a change of the tests starts a new one, so an answer
  // that began before the change is never installed, and a version-B revision is chosen only on a read of
  // the generation now current.
  let testsGen = 0;
  let testsRead = { at: -Infinity, tests: {}, gen: 0 };
  const readTests = async (path) => (await readJson(path))?.tests ?? {};
  async function runningTests(path) {
    if (Date.now() - testsRead.at >= testsTtlMs) {
      const gen = testsGen;
      // Marked as read before the answer arrives, so a busy page does not start one read per request.
      testsRead = { at: Date.now(), tests: testsRead.tests, gen: testsRead.gen };
      const tests = await readTests(path);
      if (gen !== testsGen) return {};
      testsRead = { at: Date.now(), tests, gen };
    }
    return testsRead.tests;
  }

  // The page records (HAO-1300): the published pages and the revisions a page test may show, as the API's
  // private read says. A read that fails keeps the last one that came back, so a published page stays up
  // while the API is down; with none ever read, every code page is still served.
  let recordsRead = { at: -Infinity, view: null };
  // Records the founder took down through this service. A record's id is its own for good, so a read that
  // started before the verdict can never put one back, and the rest of the last good copy stays.
  const withdrawn = new Set();
  // Counts the verdicts seen, so a read that was in flight across one is read again at once.
  let verdicts = 0;
  // The verdict count when the read behind each view began; a view older than the latest verdict is stale.
  const viewStart = new WeakMap();
  const without = (view, since) => {
    if (!view) return view;
    const kept = {
      ...view,
      published: view.published.filter((r) => !withdrawn.has(r.id.toLowerCase())),
      revisions: view.revisions.filter((r) => !withdrawn.has(r.id.toLowerCase())),
    };
    viewStart.set(kept, since ?? viewStart.get(view) ?? -1);
    return kept;
  };
  // Reads are numbered as they start; one that begins before a read already installed answers late and is
  // dropped, so an old snapshot never replaces a newer one, whatever order the answers arrive in.
  let readsStarted = 0;
  let readsInstalled = 0;
  const RECORDS_RETRY_MS = 5_000;
  async function currentRecords(path, module) {
    if (Date.now() - recordsRead.at >= recordsTtlMs) {
      // Marked as read before the answer arrives, so a busy page does not start one read per request.
      recordsRead = { at: Date.now(), view: recordsRead.view };
      const before = verdicts;
      const mine = (readsStarted += 1);
      const fresh = await readJson(path);
      if (mine < readsInstalled) return recordsRead.view;
      // A whole answer that the renderer's own schema accepts replaces the last good one; anything else keeps it.
      const usable = fresh ? without(module.readRecordsView(fresh), before) : null;
      if (usable) readsInstalled = mine;
      recordsRead = usable
        ? { at: before === verdicts ? Date.now() : -Infinity, view: usable }
        : {
            at: Date.now() - recordsTtlMs + Math.min(RECORDS_RETRY_MS, recordsTtlMs),
            view: recordsRead.view,
          };
    }
    return recordsRead.view;
  }

  // A founder's verdict that changes what is live, seen on its way through this service: the next request
  // reads the records again. Unpublish also removes that record from the last good copy, so an API that then
  // does not answer cannot bring the page back, while every other record stays.
  // A change of the page tests is one of them too: whether a held revision is version B depends on when the test started.
  const RECORD_CHANGES =
    /^\/v1\/(?:growth\/(?:pages\/([^/]+)\/unpublish|drafts\/[^/]+\/(?:approve|change))|founder\/settings\/website_page_tests)$/;
  function noticeRecordChange(req, res, pathname) {
    if (req.method !== 'POST') return;
    const verdict = RECORD_CHANGES.exec(pathname);
    if (!verdict) return;
    res.on('finish', () => {
      if (res.statusCode !== 200) return;
      verdicts += 1;
      if (verdict[1]) withdrawn.add(decodeURIComponent(verdict[1]).toLowerCase());
      recordsRead = { at: -Infinity, view: without(recordsRead.view) };
      if (pathname.startsWith('/v1/founder/')) {
        // Until a read after the change comes back, every visitor is shown the standard page.
        testsGen += 1;
        testsRead = { at: -Infinity, tests: {}, gen: -1 };
      }
      crawlerOut = new WeakMap();
    });
  }

  // The page renderer the build wrote beside the pages, loaded once. A build without one draws no records.
  let renderer;
  function loadRenderer(file) {
    renderer ??= import(pathToFileURL(file).href).then(
      (module) => {
        module.configureSite(process.env);
        return module;
      },
      () => null,
    );
    return renderer;
  }

  // What was drawn, kept by the record's own words, so a page is drawn once while its record stands.
  const drawn = new Map();
  async function draw(module, fields, options) {
    const key = createHash('sha1')
      .update(JSON.stringify([fields, options]))
      .digest('hex');
    if (drawn.has(key)) return drawn.get(key);
    let entry = null;
    try {
      const page = module.renderPageRecord(fields, options);
      if (page) {
        const data = Buffer.from(page.html);
        entry = { data, gzipped: await compress(data), indexable: page.indexable };
      }
    } catch {
      entry = null;
    }
    if (drawn.size > 500) drawn.clear();
    drawn.set(key, entry);
    return entry;
  }

  // The tag a page of a running test carries, filled in for the visitor placed in it.
  const tagged = (entry, token) => {
    const data = Buffer.from(
      entry.data
        .toString('utf8')
        .replace(VERSION_TAG, VERSION_TAG.replace('content=""', `content="${token}"`)),
    );
    return compress(data).then((gzipped) => ({ data, gzipped }));
  };

  /**
   * The version of a tested page this visitor is shown, with the cookie that keeps it. A visitor in no
   * test (the test is off or stopped, the visitor is a bot, or their browser asks not to be tracked) gets
   * the standard page with no tag and no cookie; a running test keeps the version a visitor first drew,
   * and a locked one shows everyone the page it was locked to.
   */
  async function versionFor(req, test, pageTests, given) {
    // A page drawn from a record is placed by the test in the record read's own snapshot, never a separate read.
    const entry = given !== undefined ? given : (await runningTests(pageTests.read))[test];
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

  /** An HTML page drawn for this request, sent with the headers every drawn page carries. */
  function sendDrawn(req, res, entry, headers) {
    const zipped = acceptsGzip(req.headers['accept-encoding']);
    const body = zipped ? entry.gzipped : entry.data;
    res.writeHead(headers.status ?? 200, {
      'content-type': 'text/html',
      'content-length': body.length,
      vary: headers.vary ?? 'accept-encoding',
      ...headers.extra,
      ...(zipped ? { 'content-encoding': 'gzip' } : {}),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  // The crawler files drawn for one good copy of the records, so they are made once, not on each request.
  let crawlerOut = new WeakMap();
  // A built page at the address a record can take over is revalidated, so a new approval is seen at once.
  const REPLACEABLE = /^\/[a-z0-9-]+\/[a-z0-9-]+(\/[a-z0-9-]+)?$/;
  const CRAWLER_FILES = { '/sitemap.xml': 'sitemap', '/llms.txt': 'llms', '/llms-full.txt': 'llms-full' };
  const PREVIEW_TOKEN = /^[0-9a-f-]{36}\.\d{10,16}\.[A-Za-z0-9_-]{20,64}(\.[A-Za-z0-9_-]{22})?$/;

  /**
   * Draw a page record for this request. True when the request was answered. A path with no published
   * record, a record the renderer will not draw (too thin, a city the website does not list) and an API
   * that never answered all return false, so the code page at that address is served as before.
   */
  async function servePageRecord(req, res, bare, records, pageTests) {
    const module = await loadRenderer(resolve(siteRoot, records.renderer));
    if (!module) return false;

    // The founder's preview: signed and expiring, so the API alone says whether it still stands.
    if (bare.startsWith(records.previewPrefix)) {
      const token = bare.slice(records.previewPrefix.length);
      const shown = PREVIEW_TOKEN.test(token)
        ? await readJson(`${records.read}/preview/${encodeURIComponent(token)}`)
        : null;
      const entry = shown ? await draw(module, shown.fields, { preview: true }) : null;
      // The signed address is a bearer token: whatever answers it is never kept, indexed, counted or sent on
      // as a referrer, an expired or unreadable link included, so a failure is a bare page, not the site's.
      const private_ = {
        'cache-control': 'private, no-store',
        'x-robots-tag': 'noindex, nofollow',
        'referrer-policy': 'no-referrer',
      };
      if (!entry) {
        const gone = Buffer.from(
          '<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex,nofollow"><title>Preview not available</title><p>This preview link has expired or is not available.</p>',
        );
        res.writeHead(404, {
          'content-type': 'text/html',
          'content-length': gone.length,
          ...private_,
        });
        res.end(req.method === 'HEAD' ? undefined : gone);
        return true;
      }
      sendDrawn(req, res, entry, { vary: 'accept-encoding', extra: private_ });
      return true;
    }

    const crawler = CRAWLER_FILES[bare];
    const view = await currentRecords(records.read, module);
    if (!view) return false;

    if (crawler && view.published.length) {
      // The three files are made together from one overlay, once for each good snapshot.
      let made = crawlerOut.get(view);
      if (!made) {
        const files = module.crawlerFiles(view.published);
        crawlerOut.set(
          view,
          (made = {
            sitemap: Buffer.from(files.sitemap),
            llms: Buffer.from(files.llms),
            'llms-full': Buffer.from(files.llmsFull),
          }),
        );
      }
      const data = made[crawler];
      res.writeHead(200, {
        'content-type': TYPES[extname(bare)],
        'content-length': data.length,
        // Revalidated each time, so a taken-down page leaves the files at once.
        'cache-control': 'public, max-age=0, must-revalidate',
      });
      res.end(req.method === 'HEAD' ? undefined : data);
      return true;
    }

    const record = view.published.find((r) => r.path === bare);
    if (!record) return false;
    // A trade in a city is a service page of the page tests; a suburb has none.
    const tested = record.fields.pageKind === 'trade_city';
    // Placement and the revision both come from this view; until a read after the latest verdict is installed
    // nobody is placed, and the standard page is drawn untagged and with no cookie.
    const confirmed = viewStart.get(view) === verdicts;
    const placed =
      tested && confirmed ? await versionFor(req, 'service', pageTests, view.serviceTest ?? null) : null;
    // A revision is version B only if it was approved before the who-books start of the test now running, in
    // the same snapshot of the records, so the start is what chose it. Approval is refused while a test runs
    // and serialised with a start, so none lands after the start it would otherwise look part of.
    const started = view.serviceTestStartedAt ? Date.parse(view.serviceTestStartedAt) : null;
    const revision = view.revisions.find(
      (r) => r.path === bare && started !== null && Date.parse(r.approvedAt) <= started,
    );
    let entry;
    if (placed?.version === 'price-first') {
      // Version B is the revision approved beside this page, or the same page with the price-first opening.
      entry =
        (revision && (await draw(module, revision.fields, { version: 'price-first', ownOpening: true }))) ||
        (await draw(module, record.fields, { version: 'price-first' }));
    } else {
      entry = await draw(module, record.fields, {});
      if (entry && placed) entry = await tagged(entry, 'service-standard');
    }
    if (!entry) return false;
    sendDrawn(req, res, entry, {
      vary: placed ? 'accept-encoding, cookie' : 'accept-encoding',
      extra: {
        // Revalidated each time: Unpublish and a new approval show at once, whatever sits between.
        'cache-control': placed ? 'private, no-store' : 'public, max-age=0, must-revalidate',
        ...(placed?.cookie ? { 'set-cookie': placed.cookie } : {}),
      },
    });
    return true;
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
      // A build from before page records has none.
      records,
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
      redirect(res, 301, forwarded.keepQuery ? forwarded.to + search : forwarded.to);
      return;
    }
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405);
      res.end();
      return;
    }
    // The one address a page has, whichever way it was asked for: decoded, without index.html or repeats.
    let pageKey;
    try {
      let key = decodeURIComponent(pathname).replace(/\/{2,}/g, '/');
      // Trailing slashes and index.html in any order or number are one address: /x/index.html/ is /x.
      for (let again = true; again;) {
        const next = key.replace(/\/index\.html$/, '').replace(/(.)\/+$/, '$1');
        again = next !== key;
        key = next;
      }
      pageKey = key;
    } catch {
      pageKey = bare;
    }
    // A record that cannot be drawn leaves the page to the built site, as an API that does not answer does.
    if (records && (await servePageRecord(req, res, pageKey, records, pageTests).catch(() => false))) return;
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
    const test = pageTests.pages[pageKey];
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
        candidate === base + '/_server' ||
        candidate.startsWith(base + '/_server/') ||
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
              ? await load(`${variants}/price-first${pageKey === '/' ? '' : pageKey}/index.html`)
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
          ? REPLACEABLE.test(pageKey) || CRAWLER_FILES[pageKey]
            ? 'public, max-age=0, must-revalidate'
            : `public, max-age=${carriesOffer && !closed ? Math.max(0, Math.min(300, Math.floor((Date.parse(offerClose.endsAt) - Date.now()) / 1000))) : 300}`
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
      noticeRecordChange(req, res, pathname);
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
