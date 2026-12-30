/** The playground's rules, from the captain's acceptance list for the private playground (HAO-1855 plan). */
import { execFileSync, spawn } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  IDLE_STOP_MS,
  IdleWatch,
  LIVE_PROVIDER_VARIABLES,
  builtPage,
  checkBind,
  checkoutRef,
  countsAsActivity,
  liveProviderIn,
  lockHolder,
  reachRefusal,
  releaseLock,
  supervise,
  takeLock,
  whenGroupGone,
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
  const local = () => ['127.0.0.1', '192.168.1.20', '100.101.177.1'];
  it.each(['127.0.0.1', 'localhost'])('accepts loopback %s', (host) => {
    expect(checkBind(host, undefined, local)).toBe(host);
  });
  it('accepts the named Tailscale address when it is in Tailscale range and on this machine', () => {
    expect(checkBind('100.101.177.1', '100.101.177.1', local)).toBe('100.101.177.1');
  });
  it.each([
    ['0.0.0.0', '0.0.0.0'],
    ['::', '::'],
    ['192.168.1.20', '192.168.1.20'],
    ['100.101.177.2', '100.101.177.2'],
    ['100.101.177.1', undefined],
    ['100.200.0.1', '100.200.0.1'],
    ['10.0.0.5', '10.0.0.5'],
  ])('refuses %s named as %s: not loopback, or not a local address in Tailscale range', (host, named) => {
    expect(() => checkBind(host, named, () => [...local(), '100.200.0.1', '10.0.0.5'])).toThrow(
      /refusing to listen/,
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
    expect(() => takeLock(file, 4444, () => false)).toThrow(/another start is taking/);
    expect(readFileSync(file, 'utf8')).toBe('4242');
  });
});

describe('a process group that will not go', () => {
  it('is killed after the grace period instead of holding the launch for ever', async () => {
    const dir = tmp();
    const file = join(dir, 'stubborn.js');
    writeFileSync(file, "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);");
    const stubborn = spawn(process.execPath, [file], { detached: true, stdio: 'ignore' });
    process.kill(stubborn.pid!, 'SIGTERM');
    await whenGroupGone(stubborn.pid!, 300, 50);
    expect(() => process.kill(-stubborn.pid!, 0)).toThrow();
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
    await whenGroupGone(parent.pid!, 30_000, 50);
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

describe('the playground refuses a live provider', () => {
  it.each([
    'OPENROUTER_API_KEY',
    'ANTHROPIC_API_KEY',
    'GEMINI_API_KEY',
    'DEEPGRAM_API_KEY',
    'HANDY_MODELS_DIRECT',
  ])('names %s when it is set', (name) => {
    expect(liveProviderIn({ [name]: 'x' })).toBe(name);
  });
  it('passes an environment with none, and an empty one', () => {
    expect(liveProviderIn({ PATH: '/bin', OPENROUTER_API_KEY: '  ' })).toBeNull();
  });
});

describe('a lock left half-made by a dying process', () => {
  const old = (path: string) =>
    utimesSync(path, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  it('is not held by an empty claim once it is old, but is while it is fresh', () => {
    const file = join(tmp(), 'lock');
    writeFileSync(file, '');
    expect(() => takeLock(file, 4242)).toThrow(/already running/);
    old(file);
    takeLock(file, 4242);
    expect(readFileSync(file, 'utf8')).toBe('4242');
  });
  it('is not blocked for ever by an unfinished takeover', () => {
    const file = join(tmp(), 'lock');
    writeFileSync(file, '99999999');
    mkdirSync(`${file}.takeover`);
    expect(() => takeLock(file, 4242, () => false)).toThrow(/another start is taking/);
    old(`${file}.takeover`);
    takeLock(file, 4242, () => false);
    expect(readFileSync(file, 'utf8')).toBe('4242');
  });
});

describe('who may reach the playground', () => {
  const allowed = { hosts: ['100.101.177.1:4396'], origins: ['http://100.101.177.1:4396'] };
  const ask = (o: Partial<Parameters<typeof reachRefusal>[0]>) =>
    reachRefusal({ host: '100.101.177.1:4396', origin: null, method: 'GET', path: '/chat/', ...o }, allowed)
      ?.status ?? null;
  it('answers its own host, and nothing under another name', () => {
    expect(ask({})).toBeNull();
    expect(ask({ host: 'rebound.example:4396' })).toBe(421);
    expect(ask({ host: null })).toBe(421);
  });
  it('takes a change from its own page, a webhook with no Origin, and nothing from another page', () => {
    expect(ask({ method: 'POST', path: '/__bench/send', origin: allowed.origins[0] })).toBeNull();
    expect(ask({ method: 'POST', path: '/webhooks/twilio/x/messages' })).toBeNull();
    expect(ask({ method: 'POST', path: '/__bench/send' })).toBe(403);
    expect(ask({ method: 'POST', path: '/v1/anything', origin: 'http://evil.example' })).toBe(403);
  });
});

describe('the lock belongs to the serving process', () => {
  it('shows its holder while it lives, and frees only its own lock', () => {
    const file = join(tmp(), 'lock');
    expect(lockHolder(file)).toBeNull();
    takeLock(file, process.pid);
    expect(lockHolder(file)).toBe(process.pid);
    releaseLock(file, process.pid + 1);
    expect(existsSync(file)).toBe(true);
    releaseLock(file, process.pid);
    expect(existsSync(file)).toBe(false);
    writeFileSync(file, '99999999');
    expect(lockHolder(file)).toBeNull();
  });
});

describe('the real launcher, started and stopped', () => {
  it('builds the ref, serves its page and commit, plays one scripted turn, adds an invented customer, refuses a second playground, and frees the lock on stop', async () => {
    const dir = tmp();
    const root = resolve(import.meta.dirname, '..', '..');
    const commit = git(root, 'rev-parse', 'HEAD');
    const port = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, '127.0.0.1', () => {
        const { port } = probe.address() as { port: number };
        probe.close(() => resolve(port));
      });
    });
    const lock = join(dir, 'lock');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      BENCH_TAILSCALE_ADDR: '127.0.0.1',
      BENCH_LOCK_FILE: lock,
    };
    for (const name of LIVE_PROVIDER_VARIABLES) delete env[name];
    const launch = () =>
      spawn(
        join(root, 'node_modules', '.bin', 'tsx'),
        [
          'tools/bench/playground-launch.ts',
          '--ref',
          commit,
          '--port',
          String(port),
          '--folder',
          join(dir, 'pg'),
        ],
        { cwd: root, env, detached: true },
      );
    const output: string[] = [];
    const child = launch();
    child.stdout!.on('data', (chunk) => output.push(String(chunk)));
    child.stderr!.on('data', (chunk) => output.push(String(chunk)));
    const exit = new Promise<number | null>((resolve) => child.on('exit', resolve));
    const origin = `http://127.0.0.1:${port}`;
    try {
      for (let i = 0; i < 2800 && !output.join('').includes('playground: '); i++)
        await new Promise((r) => setTimeout(r, 500));
      expect(output.join('')).toContain(`at ${commit.slice(0, 9)} on ${origin}/chat/`);
      const page = await (await fetch(`${origin}/chat/`)).text();
      expect(page).toMatch(/<script[^>]+src="\/assets\//);
      const state = (await (await fetch(`${origin}/__bench/state`)).json()) as {
        playground: { commit: string; ref: string };
      };
      expect(state.playground).toEqual(expect.objectContaining({ commit, ref: commit }));
      const { scenarios } = (await (await fetch(`${origin}/__bench/journeys`)).json()) as {
        scenarios: { id: string }[];
      };
      const turn = await fetch(`${origin}/__bench/journeys/run`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ id: scenarios[0]!.id }),
      });
      expect(turn.status).toBe(200);
      expect(((await turn.json()) as { paths: unknown[] }).paths.length).toBeGreaterThan(0);
      const added = await fetch(`${origin}/__bench/new-customer`, { method: 'POST', headers: { origin } });
      const { phone } = (await added.json()) as { phone: string };
      expect(phone).toMatch(/^\+447700900\d{3}$/);
      const after = (await (await fetch(`${origin}/__bench/state`)).json()) as { customers: string[] };
      expect(after.customers).toContain(phone);
      expect(lockHolder(lock)).not.toBeNull();
      const second = launch();
      const secondOutput: string[] = [];
      second.stderr!.on('data', (chunk) => secondOutput.push(String(chunk)));
      expect(await new Promise((resolve) => second.on('exit', resolve))).not.toBe(0);
      expect(secondOutput.join('')).toContain('a playground is already running');
      process.kill(child.pid!, 'SIGTERM');
      expect(await exit).toBe(0);
      expect(existsSync(lock)).toBe(false);
      await expect(fetch(`${origin}/__bench/fixture`)).rejects.toThrow();
    } finally {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // already gone
      }
      execFileSync('git', ['worktree', 'remove', '--force', join(dir, 'pg', 'src')], { cwd: root });
    }
  }, 1_500_000);
});
