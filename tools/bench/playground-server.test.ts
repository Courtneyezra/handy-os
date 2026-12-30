/** The scripted playground's guarantees, played against the real server process: one instance by the port bind, loopback only, synthetic data only, private reach, a shutdown that always ends. */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { signTwilio } from '@handy-os/comms/testing';
import { formEnquiryPath } from '@handy-os/contracts';

const root = resolve(import.meta.dirname, '..', '..');
const freePort = () =>
  new Promise<number>((done) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => done(port));
    });
  });
const dir = mkdtempSync(join(tmpdir(), 'playground-server-'));
mkdirSync(join(dir, 'web', 'chat'), { recursive: true });
writeFileSync(join(dir, 'web', 'chat', 'index.html'), '<h1>page</h1>');

const killGroup = (pid: number) => {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // already gone
  }
};

function start(port: number, name: string, extra: Record<string, string> = {}) {
  const output: string[] = [];
  const child = spawn(join(root, 'node_modules', '.bin', 'tsx'), ['tools/bench/server.ts'], {
    cwd: root,
    detached: true,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      EVAL_SPEND_DIR: join(dir, `spend-${name}`),
      BENCH_PLAYGROUND: '1',
      BENCH_PERSIST: '1',
      BENCH_DATA_DIR: join(dir, `data-${name}`),
      BENCH_OUT_DIR: join(dir, `out-${name}`),
      BENCH_WEB_DIR: join(dir, 'web'),
      BENCH_COMMIT: 'a'.repeat(40),
      BENCH_REF: 'fix-branch',
      BENCH_HOST: '127.0.0.1',
      BENCH_API_PORT: String(port),
      BENCH_WEB_PORT: String(port),
      BENCH_ORIGIN: `http://127.0.0.1:${port}`,
      ...extra,
    },
  });
  child.stdout!.on('data', (chunk) => output.push(String(chunk)));
  child.stderr!.on('data', (chunk) => output.push(String(chunk)));
  const exit = new Promise<number | null>((done) => child.on('exit', done));
  return { child, output: () => output.join(''), exit };
}
const send = (port: number, method: string, path: string, headers: Record<string, string>, body?: string) =>
  new Promise<{ status: number; text: string }>((done, fail) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => done({ status: res.statusCode!, text }));
    });
    req.on('error', fail);
    req.end(body);
  });

describe('refused at start', () => {
  it('names the live provider it will not run beside', async () => {
    const run = start(await freePort(), 'live', { OPENROUTER_API_KEY: 'not-a-real-key' });
    expect(await run.exit).not.toBe(0);
    expect(run.output()).toContain('OPENROUTER_API_KEY');
  }, 120_000);
  it.each(['0.0.0.0', '192.168.1.20', '100.100.1.2'])(
    'will not listen on %s even when the environment names it',
    async (host) => {
      const run = start(await freePort(), 'bind', { BENCH_HOST: host });
      expect(await run.exit).not.toBe(0);
      expect(run.output()).toContain('listens on 127.0.0.1 only');
    },
    120_000,
  );
});

describe('one running playground', () => {
  it('refuses a second, takes only invented contacts, answers only its own host and page, and shuts down clean', async () => {
    const port = await freePort();
    const first = start(port, 'a');
    try {
      let up = false;
      for (let i = 0; i < 240 && !up; i++) {
        up = await send(port, 'GET', '/__bench/fixture', { host: `127.0.0.1:${port}` }).then(
          (r) => r.status === 200,
          () => false,
        );
        if (!up) await new Promise((r) => setTimeout(r, 500));
      }
      expect(up, first.output()).toBe(true);
      const host = `127.0.0.1:${port}`;
      const origin = `http://${host}`;
      const { businessId, businessPhone } = JSON.parse(
        (await send(port, 'GET', '/__bench/fixture', { host })).text,
      ) as { businessId: string; businessPhone: string };

      // Single instance: a second start on the same port is refused before it touches any data, and leaves the first running.
      const second = start(port, 'b');
      expect(await second.exit).not.toBe(0);
      expect(second.output()).toContain('a playground is already running');
      expect((await send(port, 'GET', '/__bench/fixture', { host })).status).toBe(200);

      // Synthetic data only: a real-looking sender is refused on every intake path, an invented one is taken.
      const twilio = (from: string) => {
        const path = `/webhooks/twilio/${businessId}/messages`;
        const body = new URLSearchParams({
          From: `whatsapp:${from}`,
          To: `whatsapp:${businessPhone}`,
          Body: 'hello',
          MessageSid: `SM${'1'.repeat(30)}${from.slice(-2)}`,
          AccountSid: `AC${'0'.repeat(32)}`,
          NumMedia: '0',
        }).toString();
        return send(
          port,
          'POST',
          path,
          {
            host,
            'content-type': 'application/x-www-form-urlencoded',
            'x-twilio-signature': signTwilio('bench-local-twilio-token', `${origin}${path}`, body),
          },
          body,
        );
      };
      expect((await twilio('+447911123456')).status).toBe(403);
      expect((await twilio('+447700900702')).status).toBe(200);
      const form = (phone: string, id: string) =>
        send(
          port,
          'POST',
          formEnquiryPath(businessId),
          { host, 'content-type': 'application/json' },
          JSON.stringify({ submissionId: id, message: 'hello', phone }),
        );
      expect((await form('+447911123456', '11111111-1111-4111-8111-111111111111')).status).toBe(403);
      expect((await form('+447700900703', '22222222-2222-4222-8222-222222222222')).status).toBe(201);

      // Private reach: another host name (a rebound DNS name), or a change from another site's page, is refused.
      expect((await send(port, 'GET', '/__bench/fixture', { host: 'evil.example' })).status).toBe(421);
      expect(
        (await send(port, 'POST', '/__bench/new-customer', { host, origin: 'http://evil.example' })).status,
      ).toBe(403);
      expect((await send(port, 'POST', '/__bench/new-customer', { host })).status).toBe(403);
      expect(
        (
          await send(
            port,
            'POST',
            formEnquiryPath(businessId),
            { host, origin: 'http://evil.example', 'content-type': 'application/json' },
            '{}',
          )
        ).status,
      ).toBe(403);
      expect((await send(port, 'POST', '/__bench/new-customer', { host, origin })).status).toBe(200);

      // Clean shutdown: SIGTERM drains, closes the database and frees the port.
      process.kill(first.child.pid!, 'SIGTERM');
      expect(await first.exit).toBe(0);
      expect(first.output()).toContain('stopped on SIGTERM');
      await expect(send(port, 'GET', '/__bench/fixture', { host })).rejects.toThrow();
    } finally {
      killGroup(first.child.pid!);
    }
  }, 300_000);

  it('exits after the stop timeout when a connection never ends', async () => {
    const port = await freePort();
    const run = start(port, 'hang', { BENCH_STOP_TIMEOUT_MS: '3000' });
    try {
      for (let i = 0; i < 240; i++) {
        if (
          await send(port, 'GET', '/__bench/fixture', { host: `127.0.0.1:${port}` }).then(
            (r) => r.status === 200,
            () => false,
          )
        )
          break;
        await new Promise((r) => setTimeout(r, 500));
      }
      // A form post whose body never arrives is a request in flight that never ends.
      const { businessId } = JSON.parse(
        (await send(port, 'GET', '/__bench/fixture', { host: `127.0.0.1:${port}` })).text,
      ) as { businessId: string };
      const hung = connect(port, '127.0.0.1');
      hung.on('error', () => undefined);
      hung.write(
        `POST ${formEnquiryPath(businessId)} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{"submissionId"`,
      );
      await new Promise((r) => setTimeout(r, 500));
      run.child.kill('SIGTERM');
      expect(await run.exit).toBe(1);
      expect(run.output()).toContain('shutdown timed out');
      hung.destroy();
    } finally {
      killGroup(run.child.pid!);
    }
  }, 300_000);
});
