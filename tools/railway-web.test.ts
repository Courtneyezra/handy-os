import { createServer, request, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { gunzipSync } from 'node:zlib';
import { startWeb } from '../deploy/railway/web.mjs';

let api: Server;
let worker: Server;
let workerReady = true;
const workerSaw: { method?: string; url?: string; headers: Record<string, unknown> }[] = [];
let web: Server;
let root: string;
let base: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'handy-staging-web-'));
  await writeFile(join(root, 'index.html'), '<main>Invented demo app</main>');
  await mkdir(join(root, 'assets'));
  await writeFile(
    join(root, 'assets', 'index-AbC123.js'),
    `console.log(${JSON.stringify('x'.repeat(4000))})`,
  );
  await writeFile(join(root, 'assets', 'poppins-AbC123.woff2'), Buffer.from([0x77, 0x4f, 0x46, 0x32]));
  api = createServer((req, res) => {
    if (req.url === '/v1/reset-before-headers') {
      req.socket.destroy();
      return;
    }
    if (req.url === '/v1/reset-mid-body') {
      res.writeHead(200, { 'content-length': '1000' });
      res.write('partial');
      setTimeout(() => req.socket.destroy(), 20);
      return;
    }
    if (req.url === '/v1/slow-upload') {
      req.resume();
      return;
    }
    res.end(`api:${req.url}`);
  }).listen(0, '127.0.0.1');
  await once(api, 'listening');
  const address = api.address();
  if (!address || typeof address === 'string') throw new Error('missing API port');
  worker = createServer((req, res) => {
    workerSaw.push({ method: req.method, url: req.url, headers: req.headers });
    res.writeHead(workerReady ? 200 : 503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: workerReady ? 'ready' : 'not_ready' }));
  }).listen(0, '127.0.0.1');
  await once(worker, 'listening');
  const workerAddress = worker.address();
  if (!workerAddress || typeof workerAddress === 'string') throw new Error('missing worker port');
  web = startWeb({
    port: 0,
    root,
    apiUrl: `http://127.0.0.1:${address.port}`,
    workerUrl: `http://127.0.0.1:${workerAddress.port}`,
  });
  await once(web, 'listening');
  const publicAddress = web.address();
  if (!publicAddress || typeof publicAddress === 'string') throw new Error('missing web port');
  base = `http://127.0.0.1:${publicAddress.port}`;
});
afterAll(async () => {
  await Promise.all([
    new Promise<void>((resolve) => web.close(() => resolve())),
    new Promise<void>((resolve) => api.close(() => resolve())),
    new Promise<void>((resolve) => worker.close(() => resolve())),
  ]);
  await rm(root, { recursive: true });
});
it.each(['/ready', '/v1/jobs', '/webhooks/clerk', '/public/v1/quotes/demo', '/q/demo?preview=1'])(
  'proxies %s to the private API',
  async (path) => {
    expect(await (await fetch(base + path)).text()).toBe(`api:${path}`);
  },
);
it('serves the static app for browser navigation', async () => {
  const reply = await fetch(base + '/quote/demo');
  expect(reply.headers.get('content-type')).toBe('text/html');
  expect(await reply.text()).toContain('Invented demo app');
});
it("serves Apple's domain association file as itself, not as the app page", async () => {
  await mkdir(join(root, '.well-known'));
  await writeFile(join(root, '.well-known', 'apple-developer-merchantid-domain-association'), '7B22707370');
  const reply = await fetch(base + '/.well-known/apple-developer-merchantid-domain-association');
  expect(reply.status).toBe(200);
  expect(await reply.text()).toBe('7B22707370');
});
it("shows the worker's readiness at /worker/ready, and nothing else of the worker", async () => {
  const ready = await fetch(base + '/worker/ready?probe=1', { headers: { cookie: 'session=invented' } });
  expect([ready.status, await ready.json()]).toEqual([200, { status: 'ready' }]);
  // The worker is asked for /ready alone: no query, cookie or body of the caller's reaches it.
  expect(workerSaw.at(-1)).toMatchObject({ method: 'GET', url: '/ready' });
  expect(workerSaw.at(-1)?.headers).not.toHaveProperty('cookie');

  // A worker that is not ready is seen from outside: an uptime check on this path fails.
  workerReady = false;
  const down = await fetch(base + '/worker/ready');
  expect([down.status, await down.json()]).toEqual([503, { status: 'not_ready' }]);
  workerReady = true;

  const asked = workerSaw.length;
  expect((await fetch(base + '/worker/ready', { method: 'POST', body: 'x' })).status).toBe(405);
  // Any other path under /worker is the app's page, never the worker.
  expect(await (await fetch(base + '/worker/health')).text()).toContain('Invented demo app');
  expect(workerSaw.length).toBe(asked);
});
it('answers 502 at /worker/ready when the worker cannot be reached', async () => {
  const gone = createServer().listen(0, '127.0.0.1');
  await once(gone, 'listening');
  const address = gone.address();
  if (!address || typeof address === 'string') throw new Error('missing port');
  await new Promise<void>((resolve) => gone.close(() => resolve()));
  const lonely = startWeb({ port: 0, root, workerUrl: `http://127.0.0.1:${address.port}` });
  await once(lonely, 'listening');
  const at = lonely.address();
  if (!at || typeof at === 'string') throw new Error('missing web port');
  try {
    expect((await fetch(`http://127.0.0.1:${at.port}/worker/ready`)).status).toBe(502);
  } finally {
    await new Promise<void>((resolve) => lonely.close(() => resolve()));
  }
});
it('refuses a public address for either private upstream', () => {
  expect(() => startWeb({ port: 0, root, apiUrl: 'https://api.example.invalid' })).toThrow(
    /API_INTERNAL_URL/,
  );
  expect(() => startWeb({ port: 0, root, workerUrl: 'https://worker.example.invalid' })).toThrow(
    /WORKER_INTERNAL_URL/,
  );
});
it('compresses the app for a browser that accepts it, and names what may be kept', async () => {
  // fetch asks for gzip and unpacks it; node:http shows what is on the wire.
  const wire = (path: string, headers: Record<string, string> = {}) =>
    new Promise<{ headers: Record<string, unknown>; body: Buffer }>((resolve, reject) => {
      request(base + path, { headers }, (reply) => {
        const chunks: Buffer[] = [];
        reply.on('data', (chunk: Buffer) => chunks.push(chunk));
        reply.on('end', () => resolve({ headers: reply.headers, body: Buffer.concat(chunks) }));
      })
        .on('error', reject)
        .end();
    });
  const script = await wire('/assets/index-AbC123.js', { 'accept-encoding': 'gzip, br' });
  expect(script.headers).toMatchObject({
    'content-type': 'text/javascript',
    'content-encoding': 'gzip',
    vary: 'accept-encoding',
    'cache-control': 'public, max-age=31536000, immutable',
  });
  expect(script.body.length).toBeLessThan(400);
  expect(gunzipSync(script.body).toString()).toContain('console.log(');
  expect(Number(script.headers['content-length'])).toBe(script.body.length);

  const plain = await wire('/assets/index-AbC123.js');
  expect(plain.headers['content-encoding']).toBeUndefined();
  expect(plain.body.toString()).toContain('console.log(');

  for (const encoding of ['gzip;q=0, identity', '*;q=0', 'gzip;q=0, *;q=1']) {
    const rejected = await wire('/assets/index-AbC123.js', { 'accept-encoding': encoding });
    expect(rejected.headers['content-encoding'], encoding).toBeUndefined();
    expect(rejected.body, encoding).toEqual(plain.body);
  }
  for (const encoding of ['*', '*;q=0.5', 'gzip;q=0.5, *;q=0', 'GZIP; q=1']) {
    const accepted = await wire('/assets/index-AbC123.js', { 'accept-encoding': encoding });
    expect(accepted.headers['content-encoding'], encoding).toBe('gzip');
    expect(gunzipSync(accepted.body), encoding).toEqual(plain.body);
  }

  // A font is compressed already.
  const font = await wire('/assets/poppins-AbC123.woff2', { 'accept-encoding': 'gzip' });
  expect(font.headers['content-type']).toBe('font/woff2');
  expect(font.headers['content-encoding']).toBeUndefined();
  expect(font.body).toEqual(Buffer.from([0x77, 0x4f, 0x46, 0x32]));

  // The page is asked for again each time, so a release is seen at once; so is a path it routes.
  for (const path of ['/', '/quote/demo', '/assets/gone-Old999.js']) {
    const page = await wire(path, { 'accept-encoding': 'gzip' });
    expect(page.headers, path).toMatchObject({ 'content-type': 'text/html', 'cache-control': 'no-cache' });
    expect(gunzipSync(page.body).toString(), path).toContain('Invented demo app');
  }
});
it('answers 502 when the API drops the connection before replying, and keeps serving', async () => {
  expect((await fetch(base + '/v1/reset-before-headers')).status).toBe(502);
  expect(await (await fetch(base + '/ready')).text()).toBe('api:/ready');
});
it('cuts the browser off when the API resets mid-response, and keeps serving', async () => {
  const reply = await fetch(base + '/v1/reset-mid-body');
  expect(reply.status).toBe(200);
  await expect(reply.text()).rejects.toThrow();
  expect(await (await fetch(base + '/ready')).text()).toBe('api:/ready');
});
it('survives a browser that aborts its upload, and keeps serving', async () => {
  const upload = request(base + '/v1/slow-upload', { method: 'POST', headers: { 'content-length': '1000' } });
  upload.on('error', () => undefined);
  upload.write('partial');
  await new Promise((resolve) => setTimeout(resolve, 50));
  upload.destroy();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await (await fetch(base + '/ready')).text()).toBe('api:/ready');
});

it('ends a proxied live stream when the process is told to stop, so the deploy does not wait on it', async () => {
  const stream = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(': connected\n\n');
  }).listen(0, '127.0.0.1');
  await once(stream, 'listening');
  const address = stream.address();
  if (!address || typeof address === 'string') throw new Error('missing stream port');
  const own = startWeb({
    port: 0,
    root,
    apiUrl: `http://127.0.0.1:${address.port}`,
    workerUrl: `http://127.0.0.1:${address.port}`,
  });
  await once(own, 'listening');
  try {
    const port = (own.address() as { port: number }).port;
    const reply = await fetch(`http://127.0.0.1:${port}/v1/desk/live`);
    const reader = reply.body!.getReader();
    await reader.read();
    own.endStreams();
    const end = await Promise.race([
      reader.read().then((r) => r.done),
      new Promise((resolve) => setTimeout(() => resolve('still open'), 2000)),
    ]);
    expect(end).toBe(true);
  } finally {
    own.closeAllConnections();
    own.close();
    stream.closeAllConnections();
    stream.close();
  }
});
