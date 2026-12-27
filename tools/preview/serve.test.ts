/** Intent: the preview serves only its own built files, to GET, and never binds to the production dev ports or every interface. */
import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listen, PREVIEW_HOST, PREVIEW_PORT } from './serve.mjs';

let dir: string;
let server: Server;
let base: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<p>home</p>');
  fs.mkdirSync(path.join(dir, 'fonts'));
  fs.writeFileSync(path.join(dir, 'fonts', 'a.woff2'), 'f');
  fs.writeFileSync(path.join(path.dirname(dir), 'preview-secret.txt'), 'secret');
  server = await listen(dir, { host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(path.join(path.dirname(dir), 'preview-secret.txt'), { force: true });
});

describe('preview server', () => {
  it('serves the home page and a font with a policy that forbids network calls', async () => {
    const home = await fetch(`${base}/`);
    expect(await home.text()).toBe('<p>home</p>');
    expect(home.headers.get('content-security-policy')).toContain("connect-src 'none'");
    const font = await fetch(`${base}/fonts/a.woff2`);
    expect(font.headers.get('content-type')).toBe('font/woff2');
  });

  it('refuses a path outside the build, and any method but GET', async () => {
    const out = await fetch(`${base}/..%2Fpreview-secret.txt`);
    expect(out.status).toBe(403);
    expect((await fetch(`${base}/`, { method: 'POST', body: 'x' })).status).toBe(405);
    expect((await fetch(`${base}/missing`)).status).toBe(404);
  });

  it('is fixed to 100.101.177.1:4291 and refuses ports 5173 and 4273 and every interface', () => {
    expect([PREVIEW_HOST, PREVIEW_PORT]).toEqual(['100.101.177.1', 4291]);
    expect(() => listen(dir, { port: 5173 })).toThrow();
    expect(() => listen(dir, { port: 4273 })).toThrow();
    expect(() => listen(dir, { host: '0.0.0.0' })).toThrow();
  });
});
