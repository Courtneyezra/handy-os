/** The scripted playground's guarantees, played against the real server process: one instance by the port bind, loopback only, synthetic data only, private reach, a shutdown that always ends. */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { signTwilio } from '@handy-os/comms/testing';
import pg from 'pg';
import { formEnquiryPath } from '@handy-os/contracts';
import { RUN_POSTGRES } from '@handy-os/db/testing';

// The test run's one PostgreSQL server: the playground makes its database there and drops it on exit.
const serverUrl = ((await (await fetch(process.env[RUN_POSTGRES]!)).json()) as { url: string }).url;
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

// The folder every run's data, output and page go in is removed, and the run fails if it is still there.
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  expect(existsSync(dir)).toBe(false);
});

const killGroup = (pid: number) => {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // already gone
  }
};

function start(port: number, name: string, extra: Record<string, string> = {}) {
  const output: string[] = [];
  const child = spawn(process.execPath, ['--import', 'tsx', 'tools/bench/server.ts'], {
    cwd: root,
    detached: true,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      EVAL_SPEND_DIR: join(dir, `spend-${name}`),
      BENCH_PLAYGROUND: '1',
      BENCH_POSTGRES_URL: serverUrl,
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
      res.on('error', fail);
    });
    req.on('error', fail);
    req.end(body);
  });

const waitUp = async (port: number) => {
  for (let i = 0; i < 240; i++) {
    const up = await send(port, 'GET', '/__bench/fixture', { host: `127.0.0.1:${port}` }).then(
      (r) => r.status === 200,
      () => false,
    );
    if (up) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
};
const addCustomer = async (port: number) =>
  (
    JSON.parse(
      (
        await send(port, 'POST', '/__bench/new-customer', {
          host: `127.0.0.1:${port}`,
          origin: `http://127.0.0.1:${port}`,
        })
      ).text,
    ) as { phone: string }
  ).phone;

/** The playground database a running server made, named in its own output. */
const databaseOf = (run: { output: () => string }) =>
  /playground database: (playground_\w+)/.exec(run.output())?.[1] ?? '';

const onServer = async <T>(database: string, work: (client: pg.Client) => Promise<T>) => {
  const url = new URL(serverUrl);
  url.pathname = `/${database}`;
  const client = new pg.Client({ connectionString: url.href });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
};
const databaseExists = (name: string) =>
  onServer('postgres', async (client) =>
    Boolean((await client.query('select 1 from pg_database where datname = $1', [name])).rowCount),
  );

/** How many contact rows a playground database holds for a number. */
const rowsFor = (database: string, phone: string) =>
  onServer(database, async (client) =>
    Number(
      (await client.query('select count(*) from party_identifiers where value = $1', [phone])).rows[0].count,
    ),
  );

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
      expect((await twilio('+447700900500')).status).toBe(403);
      expect((await twilio('+447700900702')).status).toBe(200);
      expect(await rowsFor(databaseOf(first), '+447700900500')).toBe(0);
      expect(await rowsFor(databaseOf(first), '+447700900702')).toBe(1);
      const form = (phone: string, id: string) =>
        send(
          port,
          'POST',
          formEnquiryPath(businessId),
          { host, 'content-type': 'application/json' },
          JSON.stringify({ submissionId: id, message: 'hello', phone }),
        );
      expect((await form('+447700900500', '11111111-1111-4111-8111-111111111111')).status).toBe(403);
      expect(await rowsFor(databaseOf(first), '+447700900500')).toBe(0);
      expect((await form('+447700900703', '22222222-2222-4222-8222-222222222222')).status).toBe(201);
      expect(await rowsFor(databaseOf(first), '+447700900703')).toBe(1);

      // The voice webhook hangs up on a non-fixture caller.
      const voice = (from: string) => {
        const path = `/webhooks/twilio/${businessId}/voice`;
        const body = new URLSearchParams({
          From: from,
          To: businessPhone,
          CallSid: `CA${'2'.repeat(30)}${from.slice(-2)}`,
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
      expect((await voice('+447700900500')).text).toContain('<Hangup');
      expect(await rowsFor(databaseOf(first), '+447700900500')).toBe(0);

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
      // A payment settles only on the page's own POST: no other method, and no POST from another page.
      const pay = '/__bench/pay/fake_pay_1';
      for (const method of ['HEAD', 'PUT', 'DELETE'])
        expect((await send(port, method, pay, { host, origin })).status, method).toBe(405);
      expect((await send(port, 'POST', pay, { host })).status).toBe(403);
      expect((await send(port, 'POST', pay, { host, origin: 'http://evil.example' })).status).toBe(403);

      // Every change the page can make needs the playground's own Origin.
      for (const path of ['/__bench/new-customer', '/__bench/send', '/__bench/journeys/run']) {
        expect((await send(port, 'POST', path, { host })).status, path).toBe(403);
        expect((await send(port, 'POST', path, { host, origin: 'http://evil.example' })).status, path).toBe(
          403,
        );
      }
      await addCustomer(port);

      // Clean shutdown: SIGTERM drains, closes the database and frees the port.
      process.kill(first.child.pid!, 'SIGTERM');
      expect(await first.exit).toBe(0);
      expect(first.output()).toContain('stopped on SIGTERM');
      await expect(send(port, 'GET', '/__bench/fixture', { host })).rejects.toThrow();
    } finally {
      killGroup(first.child.pid!);
    }
  }, 300_000);

  it('answers the request it is in the middle of before it stops, and exits cleanly', async () => {
    const port = await freePort();
    const host = `127.0.0.1:${port}`;
    const origin = `http://${host}`;
    const run = start(port, 'drain', { BENCH_STOP_GRACE_MS: '600000' });
    try {
      expect(await waitUp(port), run.output()).toBe(true);
      const { scenarios } = JSON.parse((await send(port, 'GET', '/__bench/journeys', { host })).text) as {
        scenarios: { id: string }[];
      };
      const playing = send(
        port,
        'POST',
        '/__bench/journeys/run',
        { host, origin, 'content-type': 'application/json' },
        JSON.stringify({ id: scenarios[0]!.id }),
      );
      await new Promise((r) => setTimeout(r, 1000));
      run.child.kill('SIGTERM');
      // The request admitted before the stop gets its whole answer, then the process exits 0.
      const answered = await playing;
      expect(answered.status).toBe(200);
      expect(JSON.parse(answered.text)).toMatchObject({ id: scenarios[0]!.id });
      expect(await run.exit).toBe(0);
      expect(run.output()).toContain('stopped on SIGTERM');
      expect(run.output()).not.toMatch(/failed|Error:/);
    } finally {
      killGroup(run.child.pid!);
    }
  }, 600_000);

  it('stops cleanly even when a connection never ends', async () => {
    const port = await freePort();
    const host = `127.0.0.1:${port}`;
    const run = start(port, 'hang', { BENCH_STOP_GRACE_MS: '2000' });
    try {
      expect(await waitUp(port), run.output()).toBe(true);
      // A form post whose body never arrives is a request in flight that never ends.
      const { businessId } = JSON.parse((await send(port, 'GET', '/__bench/fixture', { host })).text) as {
        businessId: string;
      };
      const hung = connect(port, '127.0.0.1');
      hung.on('error', () => undefined);
      hung.write(
        `POST ${formEnquiryPath(businessId)} HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{"submissionId"`,
      );
      await new Promise((r) => setTimeout(r, 500));
      run.child.kill('SIGTERM');
      expect(await run.exit).toBe(0);
      expect(run.output()).toContain('stopped on SIGTERM');
      hung.destroy();
    } finally {
      killGroup(run.child.pid!);
    }
  }, 600_000);
});

describe('one way to stop', () => {
  it.each(['SIGINT', 'SIGTERM'] as const)(
    'a %s goes only through the bench drain, which ends with the playground database dropped',
    async (signal) => {
      const port = await freePort();
      const run = start(port, `sig-${signal}`);
      try {
        expect(await waitUp(port), run.output()).toBe(true);
        const database = databaseOf(run);
        expect(await databaseExists(database), run.output()).toBe(true);
        run.child.kill(signal);
        expect(await run.exit).toBe(0);
        expect(run.output()).toContain(`stopped on ${signal}`);
        expect(await databaseExists(database)).toBe(false);
      } finally {
        killGroup(run.child.pid!);
      }
    },
    240_000,
  );

  it('a Ctrl-C to the whole process group answers the request in flight, then drops its database', async () => {
    const port = await freePort();
    const host = `127.0.0.1:${port}`;
    const origin = `http://${host}`;
    const run = start(port, 'group');
    try {
      expect(await waitUp(port), run.output()).toBe(true);
      const database = databaseOf(run);
      const { scenarios } = JSON.parse((await send(port, 'GET', '/__bench/journeys', { host })).text) as {
        scenarios: { id: string }[];
      };
      const playing = send(
        port,
        'POST',
        '/__bench/journeys/run',
        { host, origin, 'content-type': 'application/json' },
        JSON.stringify({ id: scenarios[0]!.id }),
      );
      await new Promise((r) => setTimeout(r, 1000));
      // A terminal's Ctrl-C signals every process in the foreground group, not one pid.
      process.kill(-run.child.pid!, 'SIGINT');
      const answered = await playing;
      expect(answered.status).toBe(200);
      expect(JSON.parse(answered.text)).toMatchObject({ id: scenarios[0]!.id });
      expect(await run.exit).toBe(0);
      expect(run.output()).toContain('stopped on SIGINT');
      expect(await databaseExists(database)).toBe(false);
    } finally {
      killGroup(run.child.pid!);
    }
  }, 600_000);
});

describe('a start sweeps what earlier starts left', () => {
  it('drops a playground database a day old or more, and keeps a newer one and any other database', async () => {
    const made = (ageMs: number) => `playground_${Math.floor((Date.now() - ageMs) / 1000)}_${'a'.repeat(12)}`;
    const old = made(25 * 60 * 60 * 1000).replace(/a{12}$/, 'b'.repeat(12));
    const recent = made(60 * 60 * 1000).replace(/a{12}$/, 'c'.repeat(12));
    const other = `playground_notes_${Date.now()}`;
    await onServer('postgres', async (client) => {
      for (const name of [old, recent, other]) await client.query(`create database "${name}"`);
    });
    const port = await freePort();
    const run = start(port, 'sweep');
    try {
      expect(await waitUp(port), run.output()).toBe(true);
      expect(await databaseExists(old)).toBe(false);
      expect(await databaseExists(recent)).toBe(true);
      expect(await databaseExists(other)).toBe(true);
    } finally {
      killGroup(run.child.pid!);
      await onServer('postgres', async (client) => {
        for (const name of [old, recent, other, databaseOf(run)].filter(Boolean))
          await client.query(`drop database if exists "${name}" with (force)`);
      });
    }
  }, 300_000);
});
