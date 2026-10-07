import { createServer, request, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startWeb } from '../deploy/railway/web.mjs';

let api: Server;
let web: Server;
let root: string;
let base: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'handy-staging-web-'));
  await writeFile(join(root, 'index.html'), '<main>Invented demo app</main>');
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
  web = startWeb({ port: 0, root, apiUrl: `http://127.0.0.1:${address.port}` });
  await once(web, 'listening');
  const publicAddress = web.address();
  if (!publicAddress || typeof publicAddress === 'string') throw new Error('missing web port');
  base = `http://127.0.0.1:${publicAddress.port}`;
});
afterAll(async () => {
  await Promise.all([
    new Promise<void>((resolve) => web.close(() => resolve())),
    new Promise<void>((resolve) => api.close(() => resolve())),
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
