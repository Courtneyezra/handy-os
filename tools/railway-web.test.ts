import { createServer, type Server } from 'node:http';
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
