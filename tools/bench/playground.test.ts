/** The playground's rules, from the captain's acceptance list for the private playground (HAO-1855 plan). */
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableSpendMeter, resetSpendMeterForTests, type ModelClient } from '@handy-os/agents';
import { SpendGuard } from '@handy-os/evals';
import { benchClient, type BenchAccounting } from './model-client';
import {
  IDLE_STOP_MS,
  IdleWatch,
  checkBind,
  checkoutRef,
  childEnvs,
  claimInstance,
  countsAsActivity,
  intakeRefusal,
  keyLimit,
  originAllowed,
  planInstance,
  readStagingKey,
  resetData,
  supervise,
  tailnetAddress,
  turnRefusal,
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
  it('takes only an address Tailscale reports for this machine', () => {
    const reported = () => '100.101.177.1\n';
    expect(tailnetAddress(undefined, reported)).toBe('100.101.177.1');
    expect(tailnetAddress('100.101.177.1', reported)).toBe('100.101.177.1');
    expect(() => tailnetAddress('100.100.100.100', reported)).toThrow(/not an address Tailscale reports/);
    expect(() => tailnetAddress(undefined, () => '')).toThrow(/not an address/);
  });
});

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

  it('refuses a turn at the monthly cap and says why, but not below it', () => {
    expect(turnRefusal({ guardStopped: null, monthPence: 9_999, monthCapPence: 10_000 })).toBeNull();
    expect(turnRefusal({ guardStopped: null, monthPence: 10_000, monthCapPence: 10_000 })).toMatch(
      /monthly model cap of £100\.00/,
    );
  });
  it('with a zero cap a scripted client is never called, and a call below the cap is', async () => {
    const guard = guardIn(tmp());
    const zero = scripted();
    await expect(
      benchClient(
        zero.client,
        withMonthlyCap(guard, () => 0, 0),
        vi.fn(),
        accounting(),
      ).structured(call),
    ).rejects.toThrow(/cap reached/);
    expect(zero.structured).not.toHaveBeenCalled();
    const open = scripted();
    await benchClient(
      open.client,
      withMonthlyCap(guard, () => 0, 10_000),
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
      withMonthlyCap(guard, () => monthPence, 10_000),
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
    const capped = withMonthlyCap(guard, () => 0, 10_000);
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
  it('reads the key limit from OpenRouter metadata without printing the key', async () => {
    const get = vi.fn(async () => ({ data: { limit: 50, limit_remaining: 41.5, limit_reset: 'monthly' } }));
    expect(await keyLimit('sk-or-x', get)).toEqual({ limit: 50, remaining: 41.5, reset: 'monthly' });
    expect(get).toHaveBeenCalledWith('https://openrouter.ai/api/v1/key', { authorization: 'Bearer sk-or-x' });
  });
  it('gives the key to the API only, with no inherited provider credential in either child', () => {
    const { api, web } = childEnvs(
      {
        PATH: '/bin',
        HOME: '/home/x',
        ANTHROPIC_API_KEY: 'a',
        DEEPGRAM_API_KEY: 'd',
        HANDY_MODELS_DIRECT: '1',
      },
      'sk-or-staging',
      { BENCH_PLAYGROUND: '1' },
    );
    expect(api).toEqual({
      PATH: '/bin',
      HOME: '/home/x',
      BENCH_PLAYGROUND: '1',
      OPENROUTER_API_KEY: 'sk-or-staging',
    });
    expect(web).toEqual({ PATH: '/bin', HOME: '/home/x', BENCH_PLAYGROUND: '1' });
  });
});

describe('the network boundary', () => {
  it('refuses provider webhooks and non-fixture contacts on the enquiry form before storage', () => {
    expect(intakeRefusal('POST', '/webhooks/twilio/abc', 'From=whatsapp:+447700900701')).toMatch(/webhooks/);
    expect(
      intakeRefusal(
        'POST',
        '/v1/forms/b1/enquiry',
        '{"phone":"+44 7700 900 701","email":"a@example.invalid"}',
      ),
    ).toBeNull();
    expect(intakeRefusal('POST', '/v1/forms/b1/enquiry', '{"phone":"+447911123456"}')).toMatch(/invented/);
    expect(intakeRefusal('POST', '/v1/forms/b1/enquiry', '{"email":"person@gmail.com"}')).toMatch(/invented/);
    expect(intakeRefusal('GET', '/v1/desk/live', '')).toBeNull();
  });
  it('lets only the playground page change anything', () => {
    const allowed = ['http://100.101.177.1:4396'];
    expect(originAllowed('http://100.101.177.1:4396', allowed)).toBe(true);
    expect(originAllowed('https://evil.example', allowed)).toBe(false);
    expect(originAllowed(null, allowed)).toBe(false);
  });
});

describe('two instances', () => {
  const plan = (root: string, name: string, apiPort: number, webPort: number) =>
    planInstance(root, { name, apiPort, webPort }, () => true);
  it('gives a fix branch its own folders and ports beside main', () => {
    const root = tmp();
    const main = plan(root, 'main', 4395, 4396);
    claimInstance(main, {}, 4242, () => true);
    const fix = plan(root, 'fix-one', 4405, 4406);
    expect(fix.dataDir).toBe(join(root, 'instances', 'fix-one', 'data'));
    expect(fix.checkout).not.toBe(main.checkout);
  });
  it('refuses a name or a port a running instance holds, in either order of launch', () => {
    const root = tmp();
    claimInstance(plan(root, 'main', 4395, 4396), {}, 4242, () => true);
    expect(() => plan(root, 'main', 4405, 4406)).toThrow(/already running/);
    expect(() => plan(root, 'fix', 4395, 4406)).toThrow(/port/);
    const racing = plan(root, 'fix', 4405, 4396 + 1);
    expect(() => claimInstance({ ...racing, apiPort: 4395 }, {}, 4343, () => true)).toThrow(
      /already claimed/,
    );
    expect(existsSync(join(racing.folder, 'instance.json'))).toBe(false);
  });
  it('replaces the claim of a process that has died', () => {
    const root = tmp();
    const main = plan(root, 'main', 4395, 4396);
    claimInstance(main, {}, 4242, () => true);
    claimInstance(main, {}, 4343, (pid) => pid !== 4242);
    expect(JSON.parse(readFileSync(join(main.folder, 'instance.json'), 'utf8')).pid).toBe(4343);
  });
  it('resolves a relative root and needs two different valid ports', () => {
    expect(planInstance('rel-root', { name: 'main', apiPort: 4395, webPort: 4396 }).folder).toMatch(/^\//);
    expect(() => planInstance(tmp(), { name: 'main', apiPort: 4395, webPort: 4395 })).toThrow(
      /two different ports/,
    );
    expect(() => planInstance(tmp(), { name: 'main', apiPort: 80, webPort: 4395 })).toThrow(
      /two different ports/,
    );
  });
  it('wipes only the data folder for a fresh seeded start', () => {
    const p = planInstance(tmp(), { name: 'main', apiPort: 4395, webPort: 4396 });
    mkdirSync(p.dataDir, { recursive: true });
    writeFileSync(join(p.dataDir, 'chat.json'), '{}');
    mkdirSync(p.checkout, { recursive: true });
    resetData(p.dataDir);
    expect(existsSync(p.dataDir)).toBe(false);
    expect(existsSync(p.checkout)).toBe(true);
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

describe('supervising the two processes', () => {
  const dir = tmp();
  const script = (name: string, body: string) => {
    const file = join(dir, name);
    writeFileSync(file, body);
    return file;
  };
  const start = (file: string, ...args: string[]): Child =>
    spawn(process.execPath, [file, ...args], { stdio: 'ignore' });
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const pidsOf = (file: string) => readFileSync(file, 'utf8').trim().split('\n').map(Number);
  const waitFor = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
    expect(check()).toBe(true);
  };
  const web = script(
    'web.js',
    "require('fs').appendFileSync(process.argv[2], process.pid + '\\n'); setInterval(() => {}, 1000);",
  );
  const api = script(
    'api.js',
    "const fs = require('fs'); fs.appendFileSync(process.argv[2], process.pid + '\\n');" +
      "const n = fs.readFileSync(process.argv[2], 'utf8').trim().split('\\n').length;" +
      'if (n === 1) process.exit(75); setInterval(() => {}, 1000);',
  );

  it('restarts the API on a reset behind the same web server, and a stop returns only when both have exited', async () => {
    const webPids = join(dir, 'web1.pids');
    const apiPids = join(dir, 'api1.pids');
    const reset = vi.fn();
    const supervisor = supervise({
      startWeb: () => start(web, webPids),
      startApi: () => start(api, apiPids),
      reset,
      ready: async () => undefined,
    });
    await waitFor(() => existsSync(apiPids) && pidsOf(apiPids).length === 2);
    expect(reset).toHaveBeenCalledOnce();
    expect(pidsOf(webPids)).toHaveLength(1);
    const [firstApi, secondApi] = pidsOf(apiPids) as [number, number];
    expect(secondApi).not.toBe(firstApi);
    await supervisor.stop();
    expect(alive(pidsOf(webPids)[0]!)).toBe(false);
    expect(alive(secondApi)).toBe(false);
    expect(await supervisor.done).toBe(0);
  });
  it('ends the API when the web server dies on its own, with the web server exit code', async () => {
    const apiPids = join(dir, 'api2.pids');
    writeFileSync(apiPids, 'seed\n');
    const dies = script(
      'dies.js',
      `const fs = require('fs'); const t = setInterval(() => { if (fs.readFileSync(${JSON.stringify(apiPids)}, 'utf8').trim().split('\\n').length > 1) process.exit(7); }, 20);`,
    );
    const supervisor = supervise({
      startWeb: () => start(dies),
      startApi: () => start(api, apiPids),
      reset: vi.fn(),
      ready: async () => undefined,
    });
    expect(await supervisor.done).toBe(7);
    await waitFor(() => !alive(pidsOf(apiPids)[1]!));
  });
  it('stops everything when startup never becomes ready', async () => {
    const webPids = join(dir, 'web3.pids');
    const apiPids = join(dir, 'api3.pids');
    writeFileSync(apiPids, 'seed\n');
    const supervisor = supervise({
      startWeb: () => start(web, webPids),
      startApi: () => start(api, apiPids),
      reset: vi.fn(),
      ready: async () => {
        await waitFor(() => existsSync(webPids) && pidsOf(apiPids).length === 2);
        throw new Error('never came up');
      },
    });
    expect(await supervisor.done).toBe(1);
    await waitFor(() => !alive(pidsOf(webPids)[0]!) && !alive(pidsOf(apiPids)[1]!));
  });
});
