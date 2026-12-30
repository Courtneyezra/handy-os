/** The playground's rules, from the captain's acceptance list for the private playground (HAO-1855 plan). */
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GatewayModelClient,
  enableSpendMeter,
  resetSpendMeterForTests,
  spendSince,
  withProviderSpendGuard,
  type ModelClient,
  type ProviderRequest,
} from '@handy-os/agents';
import { SpendGuard } from '@handy-os/evals';
import { benchClient, oneAtATime, requestWorstCasePence, type BenchAccounting } from './model-client';
import {
  IDLE_STOP_MS,
  builtPage,
  IdleWatch,
  checkBind,
  checkoutRef,
  countsAsActivity,
  readStagingKey,
  supervise,
  takeLock,
  whenGroupGone,
  withMonthlyCap,
  type Child,
} from './playground';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
const tmp = () => mkdtempSync(join(tmpdir(), 'playground-'));
const repoWithCommits = () => {
  const repo = tmp();
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'one');
  git(repo, 'branch', 'fix-branch');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'two');
  return repo;
};
beforeEach(() => enableSpendMeter());
afterEach(() => resetSpendMeterForTests());

describe('checkout from a named ref', () => {
  it('runs a branch in its own folder and returns the commit it holds', () => {
    const repo = repoWithCommits();
    const folder = `${repo}-src`;
    const commit = checkoutRef(repo, 'fix-branch', folder);
    expect(commit).toBe(git(repo, 'rev-parse', 'fix-branch'));
    expect(git(folder, 'rev-parse', 'HEAD')).toBe(commit);
    expect(commit).not.toBe(git(repo, 'rev-parse', 'main'));
  });
  it('refuses a ref that does not exist before touching a folder', () => {
    const repo = repoWithCommits();
    expect(() => checkoutRef(repo, 'no-such-branch', join(repo, 'src'))).toThrow(/no branch or commit/);
    expect(existsSync(join(repo, 'src'))).toBe(false);
  });
  it('reuses an unchanged clean checkout with its run output, and replaces a changed one', () => {
    const repo = repoWithCommits();
    const folder = `${repo}-src`;
    appendFileSync(join(repo, '.git', 'info', 'exclude'), 'run-output.txt\n');
    checkoutRef(repo, 'fix-branch', folder);
    writeFileSync(join(folder, 'run-output.txt'), 'kept');
    checkoutRef(repo, 'fix-branch', folder);
    expect(readFileSync(join(folder, 'run-output.txt'), 'utf8')).toBe('kept');
    checkoutRef(repo, 'main', folder);
    expect(git(folder, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'main'));
    expect(existsSync(join(folder, 'run-output.txt'))).toBe(false);
  });
});

describe('where it may listen', () => {
  it.each(['127.0.0.1', 'localhost', '100.101.177.1'])('accepts %s', (host) => {
    expect(checkBind(host, '100.101.177.1')).toBe(host);
  });
  it.each(['0.0.0.0', '::', '192.168.1.20', '100.101.177.2', '10.0.0.5'])('refuses %s', (host) => {
    expect(() => checkBind(host, '100.101.177.1')).toThrow(/refusing to listen/);
  });
});

const CAPS = { runPence: 2_000, dayPence: 2_000 };
describe('spend caps at the provider seam', () => {
  const guardIn = (dir: string, runPence = 2_000) =>
    SpendGuard.begin({
      runId: `playground-${Math.random()}`,
      kind: 'local-messaging-bench',
      projectedPence: 0,
      caps: { runPence, dayPence: 2_000, allowParallel: true },
      dir,
    });
  const scripted = () => {
    const structured = vi.fn(async () => ({ output: { ok: true }, error: null }));
    return { structured, client: { structured } as unknown as ModelClient };
  };
  const accounting = (): BenchAccounting => ({ failure: null, stopping: false });
  const call = { role: 'lead', model: 'claude-haiku-5-5' } as never;

  it('with a zero cap a scripted client is never called, and a call below the cap is; the stop says why', async () => {
    const guard = guardIn(tmp());
    const zero = scripted();
    await expect(
      benchClient(
        zero.client,
        withMonthlyCap(guard, () => 0, 0, CAPS),
        vi.fn(),
        accounting(),
      ).structured(call),
    ).rejects.toThrow(/monthly model cap/);
    expect(zero.structured).not.toHaveBeenCalled();
    const open = scripted();
    await benchClient(
      open.client,
      withMonthlyCap(guard, () => 0, 10_000, CAPS),
      vi.fn(),
      accounting(),
    ).structured(call);
    expect(open.structured).toHaveBeenCalledOnce();
    guard.finish('test');
  });
  it('counts what another instance spent this month before the next call is admitted', async () => {
    const guard = guardIn(tmp());
    let monthPence = 9_000;
    const client = scripted();
    const wrapped = benchClient(
      client.client,
      withMonthlyCap(guard, () => monthPence, 10_000, CAPS),
      vi.fn(),
      accounting(),
    );
    await wrapped.structured(call);
    monthPence = 10_000;
    await expect(wrapped.structured(call)).rejects.toThrow();
    expect(client.structured).toHaveBeenCalledOnce();
    guard.finish('test');
  });
  it("passes the real guard's own day cap through as the reason", () => {
    const guard = guardIn(tmp());
    const capped = withMonthlyCap(guard, () => 0, 10_000, CAPS);
    expect(capped.add(1_999).stop).toBeNull();
    expect(capped.add(2).stop).toMatch(/£20\.00/);
    guard.finish('test');
  });
});

describe('the staging key', () => {
  const projects = JSON.stringify([
    {
      id: 'p-other',
      name: 'handy-os-production',
      environments: { edges: [{ node: { name: 'production' } }] },
    },
    {
      id: 'p-staging',
      name: 'handy-os-staging',
      environments: { edges: [{ node: { name: 'staging' } }] },
      services: { edges: [{ node: { name: 'worker' } }, { node: { name: 'api' } }] },
    },
  ]);
  it('reads it for the named project, environment and service, whatever the checkout is linked to', () => {
    const calls: string[][] = [];
    const key = readStagingKey((_cmd, args) => {
      calls.push(args);
      return args[0] === 'list' ? projects : JSON.stringify({ OPENROUTER_API_KEY: ' sk-or-test-1 ' });
    });
    expect(key).toBe('sk-or-test-1');
    expect(calls[1]).toEqual(['variables', '-p', 'p-staging', '-e', 'staging', '-s', 'worker', '--json']);
  });
  it('never puts the key in an error, and refuses a missing project or key', () => {
    const leaked = 'sk-or-leak-me';
    expect(() => readStagingKey((_c, args) => (args[0] === 'list' ? '[]' : leaked))).toThrow(
      /could not read/,
    );
    try {
      readStagingKey((_c, args) => (args[0] === 'list' ? projects : `{"OPENROUTER_API_KEY": "${leaked}"`));
    } catch (error) {
      expect(String(error)).not.toContain(leaked);
    }
    expect(() => readStagingKey((_c, args) => (args[0] === 'list' ? projects : '{}'))).toThrow(
      /no OPENROUTER_API_KEY/,
    );
  });
});

describe('one playground at a time', () => {
  it('refuses a second launch while the first lives, and replaces the file of one that has gone', () => {
    const file = join(tmp(), 'launcher.pid');
    takeLock(file, 4242, () => true);
    expect(() => takeLock(file, 4343, () => true)).toThrow(/already running \(process 4242\)/);
    takeLock(file, 4343, () => false);
    expect(readFileSync(file, 'utf8')).toBe('4343');
  });
});

describe('the lock takeover', () => {
  it('lets only one of two launches take a lock whose holder has gone', () => {
    const file = join(tmp(), 'launcher.pid');
    takeLock(file, 4242, () => true);
    // The first launch is mid-takeover when the second arrives: the second is refused, not allowed to overwrite.
    mkdirSync(`${file}.takeover`);
    expect(() => takeLock(file, 4444, () => false)).toThrow(/another launch is taking/);
    expect(readFileSync(file, 'utf8')).toBe('4242');
  });
});

describe('one spend gate', () => {
  it('runs provider calls one at a time, each after the last was booked, so parallel calls cannot share one cap', async () => {
    const gate = oneAtATime();
    const log: string[] = [];
    const call = (name: string, ms: number) =>
      gate(async () => {
        log.push(`${name} start`);
        await new Promise((r) => setTimeout(r, ms));
        log.push(`${name} end`);
        if (name === 'b') throw new Error('provider failed');
      });
    const results = await Promise.allSettled([call('a', 30), call('b', 5), call('c', 5)]);
    expect(log).toEqual(['a start', 'a end', 'b start', 'b end', 'c start', 'c end']);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
  });
});

describe('a call is reserved before it is made', () => {
  const guardIn = () =>
    SpendGuard.begin({
      runId: `reserve-${Math.random()}`,
      kind: 'local-messaging-bench',
      projectedPence: 0,
      caps: { runPence: 2_000, dayPence: 2_000, allowParallel: true },
      dir: tmp(),
    });
  const search = {
    role: 'lead',
    model: 'claude-haiku-5-5',
    query: 'Example wardrobe assembly time',
    maxSearches: 1,
  } as never;
  const answer = {
    model: 'anthropic/claude-haiku-5.5',
    usage: { prompt_tokens: 4000, completion_tokens: 120 },
    choices: [{ finish_reason: 'stop', message: { content: 'Three hours.' } }],
  };
  it('prices the request the gateway client is about to send: its exact body, output limit and searches', async () => {
    let sent = '';
    let seen: ProviderRequest | undefined;
    const inner = new GatewayModelClient({
      apiKey: 'test-key',
      fetch: (async (_url: unknown, init: { body: string }) => {
        sent = init.body;
        return new Response(JSON.stringify(answer), { status: 200 });
      }) as unknown as typeof fetch,
    });
    await withProviderSpendGuard({ before: (request) => void (seen = request), after: () => undefined }, () =>
      inner.search!(search),
    );
    expect(seen!.body).toBe(sent);
    expect(seen).toMatchObject({ model: 'claude-haiku-5-5', maxOutputTokens: 1500 });
    expect(seen!.searches).toBeGreaterThanOrEqual(1);
    const worst = requestWorstCasePence(seen)!;
    expect(worst).toBeGreaterThanOrEqual(spendSince()!.total.pence);
    expect(requestWorstCasePence({ ...seen!, model: 'not-a-priced-model' })).toBeNull();
    expect(requestWorstCasePence({ ...seen!, maxOutputTokens: null })).toBeNull();
    expect(requestWorstCasePence(undefined)).toBeNull();
    expect(requestWorstCasePence({ ...seen!, body: seen!.body + 'x'.repeat(10_000) })!).toBeGreaterThan(
      worst,
    );
  });
  it('refuses a call whose worst case does not fit, holds the room while it runs and gives it back after', () => {
    const guard = guardIn();
    const capped = withMonthlyCap(guard, () => 0, 10_000, CAPS);
    const first = capped.reserve(1_500);
    expect(first.refused).toBeNull();
    expect(capped.reserve(600).refused).toMatch(/does not fit under the caps/);
    first.release();
    first.release();
    const second = capped.reserve(600);
    expect(second.refused).toBeNull();
    second.release();
    expect(capped.reserve(null).refused).toMatch(/not priced/);
    guard.finish('test');
  });
  it('counts what the month has spent and what the day has left, not only the run', () => {
    const guard = guardIn();
    expect(withMonthlyCap(guard, () => 9_900, 10_000, CAPS).reserve(200).refused).toMatch(/does not fit/);
    expect(
      withMonthlyCap(guard, () => 0, 10_000, { runPence: 2_000, dayPence: 100 }).reserve(200).refused,
    ).toMatch(/does not fit/);
    guard.finish('test');
  });
  it('never sends a request larger than the room to the provider, and gives the room back after a failed one', async () => {
    const guard = guardIn();
    const fetcher = vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 }));
    const inner = new GatewayModelClient({ apiKey: 'test-key', fetch: fetcher as unknown as typeof fetch });
    const make = (room: number) =>
      benchClient(
        inner,
        withMonthlyCap(guard, () => 0, 10_000, { runPence: room, dayPence: 2_000 }),
        vi.fn(),
        { failure: null, stopping: false },
      );
    const refused = await make(0.01).search!(search);
    expect(refused.error).toMatch(/does not fit under the caps/);
    expect(fetcher).not.toHaveBeenCalled();
    const accepted = await make(100).search!(search);
    expect(accepted.error).toBeNull();
    expect(fetcher).toHaveBeenCalledOnce();
    fetcher.mockImplementationOnce(async () => new Response('down', { status: 503 }));
    const capped = withMonthlyCap(guard, () => 0, 10_000, { runPence: 100, dayPence: 2_000 });
    await benchClient(inner, capped, vi.fn(), { failure: null, stopping: false }).search!(search);
    expect(capped.reserve(99).refused).toBeNull();
    guard.finish('test');
  });
});

describe('parallel calls at the cap', () => {
  it('admits only the call the cap leaves room for when two arrive together', async () => {
    let used = false;
    const structured = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      used = true;
      return { output: { ok: true }, error: null };
    });
    const spend = { add: () => ({ spentPence: 0, dayPence: 0, stop: used ? 'cap reached' : null }) };
    const call = { role: 'lead', model: 'claude-haiku-5-5' } as never;
    const make = (gate?: ReturnType<typeof oneAtATime>) =>
      benchClient(
        { structured } as unknown as ModelClient,
        spend,
        vi.fn(),
        { failure: null, stopping: false },
        gate,
      );
    used = false;
    const gated = make(oneAtATime());
    const outcomes = await Promise.allSettled([gated.structured(call), gated.structured(call)]);
    expect(outcomes.map((o) => o.status)).toEqual(['fulfilled', 'rejected']);
    expect(structured).toHaveBeenCalledOnce();
    used = false;
    structured.mockClear();
    const open = make();
    await Promise.allSettled([open.structured(call), open.structured(call)]);
    expect(structured).toHaveBeenCalledTimes(2);
  });
});

describe('waiting for the whole process group', () => {
  it('resolves only after a grandchild that outlives its parent has gone', async () => {
    const dir = tmp();
    const file = join(dir, 'p.js');
    writeFileSync(
      file,
      "const { spawn } = require('child_process'); const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600)'], { stdio: 'ignore' }); require('fs').writeFileSync(process.argv[2], String(c.pid)); process.exit(0);",
    );
    const pidFile = join(dir, 'grandchild.pid');
    const parent = spawn(process.execPath, [file, pidFile], { stdio: 'ignore', detached: true });
    await new Promise((r) => parent.on('exit', r));
    const grandchild = Number(readFileSync(pidFile, 'utf8'));
    expect(() => process.kill(grandchild, 0)).not.toThrow();
    await whenGroupGone(parent.pid!, 50);
    expect(() => process.kill(grandchild, 0)).toThrow();
  });
});

describe('idle stop', () => {
  it('fires once after 2 hours with no request, and a request moves the deadline', () => {
    let now = 0;
    let fired = 0;
    const watch = new IdleWatch(
      () => fired++,
      () => now,
    );
    now = IDLE_STOP_MS - 1;
    watch.check();
    expect(fired).toBe(0);
    watch.touch();
    now += IDLE_STOP_MS - 1;
    watch.check();
    expect(fired).toBe(0);
    now += 1;
    watch.check();
    watch.check();
    expect(IDLE_STOP_MS).toBe(7_200_000);
    expect(fired).toBe(1);
  });
  it("does not count the page's own polling as use", () => {
    expect(countsAsActivity('GET', '/__bench/state')).toBe(false);
    expect(countsAsActivity('GET', '/__bench/fixture')).toBe(false);
    expect(countsAsActivity('POST', '/__bench/send')).toBe(true);
    expect(countsAsActivity('GET', '/q/abc')).toBe(true);
  });
});

describe('supervising the one process', () => {
  const dir = tmp();
  const script = (name: string, body: string) => {
    const file = join(dir, name);
    writeFileSync(file, body);
    return file;
  };
  const start = (file: string): Child => spawn(process.execPath, [file], { stdio: 'ignore' });
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const waitFor = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
    expect(check()).toBe(true);
  };
  const idle = (name: string) =>
    script(
      name,
      "require('fs').appendFileSync(process.argv[2] || process.env.PIDS, process.pid + '\\n'); process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000);",
    );

  it('a stop returns only when the process has exited', async () => {
    const pids = join(dir, 'one.pids');
    const supervisor = supervise({
      start: () => {
        const child = spawn(process.execPath, [idle('idle.js')], {
          env: { PIDS: pids },
          stdio: 'ignore',
        });
        return child;
      },
      ready: async () => undefined,
    });
    await waitFor(() => existsSync(pids));
    await supervisor.stop();
    expect(alive(Number(readFileSync(pids, 'utf8').trim()))).toBe(false);
    expect(await supervisor.done).toBe(0);
  });
  it('ends with the process own exit code when it dies on its own', async () => {
    const supervisor = supervise({
      start: () => start(script('dies.js', 'process.exit(7);')),
      ready: async () => new Promise(() => undefined),
    });
    expect(await supervisor.done).toBe(7);
  });
  it('stops the process when startup never becomes ready', async () => {
    const pids = join(dir, 'never.pids');
    const supervisor = supervise({
      start: () => spawn(process.execPath, [idle('idle2.js')], { env: { PIDS: pids }, stdio: 'ignore' }),
      ready: async () => {
        await waitFor(() => existsSync(pids));
        throw new Error('never came up');
      },
    });
    expect(await supervisor.done).toBe(1);
    expect(alive(Number(readFileSync(pids, 'utf8').trim()))).toBe(false);
  });
});

describe('the built page the API serves', () => {
  const dir = tmp();
  mkdirSync(join(dir, 'chat'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'chat', 'index.html'), '<h1>chat</h1>');
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
  writeFileSync(join(dirname(dir), 'secret.txt'), 'outside');
  it('serves the chat page and its assets with their types', async () => {
    const page = builtPage(dir, '/chat/')!;
    expect(await page.text()).toBe('<h1>chat</h1>');
    expect(page.headers.get('content-type')).toMatch(/text\/html/);
    expect(builtPage(dir, '/assets/app.js')!.headers.get('content-type')).toBe('text/javascript');
  });
  it('answers nothing for an API path, a missing file or a path out of the folder', () => {
    expect(builtPage(dir, '/v1/anything')).toBeNull();
    expect(builtPage(dir, '/__bench/state')).toBeNull();
    expect(builtPage(dir, '/assets/missing.js')).toBeNull();
    expect(builtPage(dir, '/assets/../../secret.txt')).toBeNull();
    expect(builtPage(dir, '/chat/../../secret.txt')).toBeNull();
  });
});

describe('a disposable launch of the playground process', () => {
  it('serves its page and commit from one process, adds a customer to the same database, and drains then closes PostgreSQL on SIGTERM', async () => {
    const dir = tmp();
    mkdirSync(join(dir, 'web', 'chat'), { recursive: true });
    writeFileSync(join(dir, 'web', 'chat', 'index.html'), '<h1>playground page</h1>');
    const port = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, '127.0.0.1', () => {
        const { port } = probe.address() as { port: number };
        probe.close(() => resolve(port));
      });
    });
    const origin = `http://127.0.0.1:${port}`;
    const commit = 'a'.repeat(40);
    const output: string[] = [];
    const root = resolve(import.meta.dirname, '..', '..');
    const child = spawn(join(root, 'node_modules', '.bin', 'tsx'), ['tools/bench/server.ts'], {
      cwd: root,
      detached: true,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        EVAL_SPEND_DIR: join(dir, 'spend'),
        BENCH_PLAYGROUND: '1',
        BENCH_PERSIST: '1',
        BENCH_DATA_DIR: join(dir, 'data'),
        BENCH_OUT_DIR: join(dir, 'out'),
        BENCH_WEB_DIR: join(dir, 'web'),
        BENCH_COMMIT: commit,
        BENCH_REF: 'fix-branch',
        BENCH_HOST: '127.0.0.1',
        BENCH_API_PORT: String(port),
        BENCH_WEB_PORT: String(port),
        BENCH_ORIGIN: origin,
        BENCH_MONTH_CAP_GBP: '1',
        BENCH_MAX_DAY_GBP: '0.2',
        BENCH_CAP_GBP: '0.2',
        OPENROUTER_API_KEY: 'disposable-not-a-key',
      },
    });
    child.stdout!.on('data', (chunk) => output.push(String(chunk)));
    child.stderr!.on('data', (chunk) => output.push(String(chunk)));
    const exit = new Promise<number | null>((resolve) => child.on('exit', resolve));
    try {
      let up = false;
      for (let i = 0; i < 240 && !up; i++) {
        up = await fetch(`${origin}/__bench/fixture`).then(
          (r) => r.ok,
          () => false,
        );
        if (!up) await new Promise((r) => setTimeout(r, 500));
      }
      expect(up, output.join('')).toBe(true);
      expect(await (await fetch(`${origin}/chat/`)).text()).toBe('<h1>playground page</h1>');
      const state = async () =>
        (await (await fetch(`${origin}/__bench/state`)).json()) as {
          playground: { commit: string; ref: string };
          customers: string[];
        };
      expect((await state()).playground).toMatchObject({ commit, ref: 'fix-branch' });
      const added = await fetch(`${origin}/__bench/new-customer`, { method: 'POST', headers: { origin } });
      expect(added.status).toBe(200);
      const { phone } = (await added.json()) as { phone: string };
      expect(phone).toMatch(/^\+447700900\d{3}$/);
      expect((await state()).customers).toEqual(expect.arrayContaining([phone]));
      process.kill(child.pid!, 'SIGTERM');
      expect(await exit).toBe(0);
      await whenGroupGone(child.pid!);
      expect(output.join('')).toContain('stopped on SIGTERM');
    } finally {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  }, 240_000);
});
