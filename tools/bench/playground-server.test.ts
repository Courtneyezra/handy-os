/** The scripted playground's guarantees, played against the real server process: one instance by the port bind, loopback only, synthetic data only, private reach, a shutdown that always ends. */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { signTwilio } from '@handy-os/comms/testing';
import { BUSINESS_HEADER, formEnquiryPath } from '@handy-os/contracts';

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
// The real app's shell, which every page the desk links to opens on.
writeFileSync(join(dir, 'web', 'index.html'), '<div id="root"></div>');

// The folder every run's data, output and page go in is removed, and the run fails if it is still there.
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  expect(existsSync(dir)).toBe(false);
});

/** Ends what is left of a run's process group, and never a group whose process has already exited: its number may be another's. */
const killGroup = (child: ChildProcess) => {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // already gone
  }
};

function start(port: number, name: string, extra: Record<string, string> = {}, nodeArgs: string[] = []) {
  const output: string[] = [];
  const child = spawn(process.execPath, ['--import', 'tsx', ...nodeArgs, 'tools/bench/server.ts'], {
    cwd: root,
    detached: true,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      EVAL_SPEND_DIR: join(dir, `spend-${name}`),
      BENCH_PLAYGROUND: '1',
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

/** An inbound customer message on the provider's webhook, signed as the provider signs it. */
const inbound = (port: number, businessId: string, businessPhone: string, from: string) => {
  const host = `127.0.0.1:${port}`;
  const path = `/webhooks/twilio/${businessId}/messages`;
  const body = new URLSearchParams({
    From: from,
    To: businessPhone,
    Body: 'hello',
    MessageSid: `SM${'3'.repeat(30)}${from.slice(-2)}`,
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
      'x-twilio-signature': signTwilio('bench-local-twilio-token', `http://${host}${path}`, body),
    },
    body,
  );
};
const fixtureOf = async (port: number) =>
  JSON.parse((await send(port, 'GET', '/__bench/fixture', { host: `127.0.0.1:${port}` })).text) as {
    businessId: string;
    businessPhone: string;
  };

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
      const form = (phone: string, id: string) =>
        send(
          port,
          'POST',
          formEnquiryPath(businessId),
          { host, 'content-type': 'application/json' },
          JSON.stringify({ submissionId: id, message: 'hello', phone }),
        );
      expect((await form('+447700900500', '11111111-1111-4111-8111-111111111111')).status).toBe(403);
      expect((await form('+447700900703', '22222222-2222-4222-8222-222222222222')).status).toBe(201);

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
      for (const path of ['/__bench/new-customer', '/__bench/send']) {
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
      killGroup(first.child);
    }
  }, 300_000);

  it('answers the request it is in the middle of before it stops, and exits cleanly', async () => {
    const port = await freePort();
    const run = start(port, 'drain', { BENCH_STOP_GRACE_MS: '600000' });
    try {
      expect(await waitUp(port), run.output()).toBe(true);
      const { businessId, businessPhone } = await fixtureOf(port);
      const playing = inbound(port, businessId, businessPhone, '+447700900704');
      await new Promise((r) => setTimeout(r, 300));
      run.child.kill('SIGTERM');
      // The request admitted before the stop gets its whole answer, then the process exits 0.
      const answered = await playing;
      expect(answered.status).toBe(200);
      expect(await run.exit).toBe(0);
      expect(run.output()).toContain('stopped on SIGTERM');
      expect(run.output()).not.toMatch(/failed|Error:/);
    } finally {
      killGroup(run.child);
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
      killGroup(run.child);
    }
  }, 600_000);
});

describe('one way to stop', () => {
  it.each(['SIGINT', 'SIGTERM'] as const)(
    'a %s goes only through the bench drain',
    async (signal) => {
      const port = await freePort();
      const run = start(port, `sig-${signal}`);
      try {
        expect(await waitUp(port), run.output()).toBe(true);
        run.child.kill(signal);
        expect(await run.exit).toBe(0);
        expect(run.output()).toContain(`stopped on ${signal}`);
      } finally {
        killGroup(run.child);
      }
    },
    240_000,
  );

  it('a Ctrl-C to the whole process group answers the request in flight, then exits clean', async () => {
    const port = await freePort();
    const run = start(port, 'group');
    try {
      expect(await waitUp(port), run.output()).toBe(true);
      const { businessId, businessPhone } = await fixtureOf(port);
      const playing = inbound(port, businessId, businessPhone, '+447700900705');
      await new Promise((r) => setTimeout(r, 300));
      // A terminal's Ctrl-C signals every process in the foreground group, not one pid.
      process.kill(-run.child.pid!, 'SIGINT');
      const answered = await playing;
      expect(answered.status).toBe(200);
      expect(await run.exit).toBe(0);
      expect(run.output()).toContain('stopped on SIGINT');
    } finally {
      killGroup(run.child);
    }
  }, 600_000);
});

/** What a database would leave: a postgres among the process's descendants, or a connection from it to anything but its own port. */
function databaseSigns(pid: number, port: number): string[] {
  const table = execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8' })
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), args: m[3]! }));
  const family = new Set([pid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of table)
      if (family.has(p.ppid) && !family.has(p.pid)) {
        family.add(p.pid);
        grew = true;
      }
  }
  const processes = table.filter((p) => family.has(p.pid) && /postgres/.test(p.args)).map((p) => p.args);
  const connections = execFileSync('ss', ['-tnpH', 'state', 'established'], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => [...family].some((member) => line.includes(`pid=${member},`)))
    .filter((line) => !line.trim().split(/\s+/)[2]!.endsWith(`:${port}`));
  return [...processes, ...connections];
}

const ticks = [{ id: 'questions' }];
const sessions = (port: number, origin: string, host: string) => ({
  post: (path: string, body: unknown) =>
    send(port, 'POST', path, { host, origin, 'content-type': 'application/json' }, JSON.stringify(body)),
  get: (path: string, more: Record<string, string> = {}) => send(port, 'GET', path, { host, ...more }),
});

describe('the scripted case', () => {
  it('completes from the page, saves Mark bad as a file in its own folder that a restart lists, and opens no database', async () => {
    const casesDir = join(dir, 'cases-restart');
    const port = await freePort();
    const host = `127.0.0.1:${port}`;
    const saved: string[] = [];
    const run = start(port, 'case', { BENCH_CASES_DIR: casesDir });
    try {
      expect(await waitUp(port), run.output()).toBe(true);
      const page = sessions(port, `http://${host}`, host);
      const { scenarios } = JSON.parse((await page.get('/__bench/journeys')).text) as {
        scenarios: { id: string }[];
      };
      // Only the one case is in the playground; the others belong to a later change.
      expect(scenarios.map((s) => s.id)).toEqual(['01-two-jobs-has-parts']);
      const signs: string[][] = [];
      let finished = false;
      const sampling = (async () => {
        while (!finished) {
          signs.push(databaseSigns(run.child.pid!, port));
          await new Promise((r) => setTimeout(r, 150));
        }
      })();
      const played = await page.post('/__bench/journeys/run', { id: scenarios[0]!.id });
      finished = true;
      await sampling;
      // Sampled while the case played, not after it closed: no database process and no connection out.
      expect(signs.length).toBeGreaterThan(3);
      expect(signs.flat()).toEqual([]);
      const result = JSON.parse(played.text) as {
        id: string;
        status: string;
        checks: { passed: number; total: number };
        paths: { turns: unknown[]; inspection: unknown }[];
      };
      // The scenario's own verdict, not the request's status.
      expect(result.id).toBe(scenarios[0]!.id);
      expect(result.status, played.text.slice(0, 400)).toBe('passed');
      expect(result.checks.total).toBeGreaterThan(0);
      expect(result.checks.passed).toBe(result.checks.total);
      expect(result.paths[0]!.turns.length).toBeGreaterThan(0);
      expect(result.paths[0]!.inspection).toBeTruthy();

      const marked = await page.post('/__bench/cases', {
        journey: result.id,
        path: 0,
        turn: 1,
        note: 'It asked two questions at once.',
        ticks,
        confirmedInvented: true,
      });
      expect(marked.status, marked.text).toBe(200);
      const markedId = (JSON.parse(marked.text) as { id: string }).id;
      saved.push(markedId);
      expect(existsSync(join(casesDir, `${markedId}.yaml`))).toBe(true);

      run.child.kill('SIGTERM');
      expect(await run.exit).toBe(0);
    } finally {
      killGroup(run.child);
    }

    // Started again on the same folder, the page lists the case it saved.
    const again = await freePort();
    const second = start(again, 'case-again', { BENCH_CASES_DIR: casesDir });
    try {
      expect(await waitUp(again), second.output()).toBe(true);
      const listed = JSON.parse(
        (await sessions(again, `http://127.0.0.1:${again}`, `127.0.0.1:${again}`).get('/__bench/cases')).text,
      ) as { cases: { id: string; state: string }[] };
      expect(listed.cases).toEqual([expect.objectContaining({ id: saved[0], state: 'saved' })]);
    } finally {
      killGroup(second.child);
    }
  }, 600_000);
});

// HAO-1855, part playground-property-chats, acceptance 1: New household on the running server.
describe('a household', () => {
  it('is put on the running bench with invented numbers, and each number has its own thread', async () => {
    const port = await freePort();
    const host = `127.0.0.1:${port}`;
    const run = start(port, 'household');
    try {
      expect(await waitUp(port), run.output()).toBe(true);
      const page = sessions(port, `http://${host}`, host);
      const made = await page.post('/__bench/new-household', {});
      expect(made.status, made.text + run.output()).toBe(200);
      const { writers } = JSON.parse(made.text) as {
        writers: { phone: string; role: string; home: string | null }[];
      };
      expect(writers.map((w) => w.role)).toEqual(['landlord', 'tenant', 'tenant']);
      for (const w of writers) expect(w.phone).toMatch(/^\+447700900\d{3}$/);
      const state = JSON.parse(
        (await page.get(`/__bench/state?phone=${encodeURIComponent(writers[0]!.phone)}`)).text,
      ) as {
        phone: string;
        parties: { phone: string; role: string; sent: number }[];
        messages: unknown[];
      };
      expect(state.phone).toBe(writers[0]!.phone);
      expect(state.parties.map((p) => p.role)).toEqual(['customer', 'landlord', 'tenant', 'tenant']);
      expect(state.messages).toEqual([]);
      // The same change from another site is refused, as every change is.
      const other = sessions(port, 'http://evil.example', host);
      expect((await other.post('/__bench/new-household', {})).status).toBe(403);
    } finally {
      run.child.kill('SIGTERM');
      await run.exit;
      killGroup(run.child);
    }
  }, 300_000);
});

// HAO-1855, part playground-property-flow, acceptance 1 to 4 on the running server: the household's repair from the tenant's report to the finished visit.
describe("a household's repair", () => {
  it("plays the ten steps in order, each link loads its page, and the timeline shows the payment, the booking and each party's message", async () => {
    const port = await freePort();
    const host = `127.0.0.1:${port}`;
    const run = start(port, 'repair');
    try {
      expect(await waitUp(port), run.output()).toBe(true);
      const page = sessions(port, `http://${host}`, host);
      const { writers } = JSON.parse((await page.post('/__bench/new-household', {})).text) as {
        writers: { phone: string; role: string }[];
      };
      const [landlord, planTenant, offPlanTenant] = writers as [
        (typeof writers)[0],
        (typeof writers)[0],
        (typeof writers)[0],
      ];
      for (const tenant of [planTenant, offPlanTenant]) {
        const played = await page.post('/__bench/repair/play', { phone: tenant.phone });
        const { steps } = JSON.parse(played.text) as { steps: { id: string; ok: boolean; detail: string }[] };
        expect(
          steps.map((s) => s.id),
          played.text + run.output(),
        ).toEqual([
          'report',
          'days',
          'price_sent',
          'price_page',
          'approve',
          'booked',
          'told',
          'on_the_way',
          'arrived',
          'done',
        ]);
        expect(
          steps.filter((s) => !s.ok),
          run.output(),
        ).toEqual([]);
        // The two homes are paid for differently: the plan's saved card books it as the price is sent, and the fake card provider takes the other's payment.
        expect(steps[4]!.detail).toMatch(
          tenant === planTenant ? /^booked on the plan's saved card/ : /^paid on the fake card/,
        );
      }
      const links = async (phone: string) =>
        JSON.parse((await page.get(`/__bench/links?phone=${encodeURIComponent(phone)}`)).text) as {
          links: { kind: string; sent: string; page: string }[];
          pages: { page: string }[];
          as: string | null;
        };
      // The tenant gave their days up front, so the desk sends no day-pick link; every link it did send loads its page: the shell the page opens on, and the data it reads.
      const sent = [...(await links(landlord.phone)).links, ...(await links(planTenant.phone)).links];
      expect(sent.map((l) => l.kind).sort()).toEqual(expect.arrayContaining(['price']));
      for (const link of sent) {
        expect((await page.get(link.page)).status, link.page).toBe(200);
        expect((await page.get(new URL(link.sent).pathname)).status, link.sent).toBeLessThan(400);
      }
      // The landlord's own pages are behind the stub sign-in, which knows them as their landlord.
      const own = await links(landlord.phone);
      expect(own.pages.map((p) => p.page)).toEqual([
        '/my-homes/homes',
        expect.stringMatching(/^\/my-homes\/homes\/[0-9a-f-]{36}$/),
        '/my-homes/visits',
      ]);
      const me = await page.get('/v1/landlord', {
        authorization: `Bearer ${own.as!}`,
        [BUSINESS_HEADER]: (JSON.parse((await page.get('/__bench/fixture')).text) as { businessId: string })
          .businessId,
      });
      expect(me.status, me.text).toBeLessThan(400);
      const timeline = JSON.parse(
        (await page.get(`/__bench/household/timeline?phone=${encodeURIComponent(planTenant.phone)}`)).text,
      ) as {
        entries: { kind: string; who: string }[];
      };
      const kinds = new Set(timeline.entries.map((e) => e.kind));
      expect([...kinds].sort()).toEqual(['booking', 'message', 'payment', 'step']);
      expect(new Set(timeline.entries.filter((e) => e.kind === 'message').map((e) => e.who))).toEqual(
        new Set(['tenant', 'Handy to tenant', 'Handy to landlord']),
      );
    } finally {
      run.child.kill('SIGTERM');
      await run.exit;
      killGroup(run.child);
    }
  }, 600_000);
});
