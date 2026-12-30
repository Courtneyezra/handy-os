/** The playground's rules, from the captain's acceptance list for the private playground (HAO-1855 plan). */
import { execFileSync, spawn } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
  checkoutRef,
  countsAsActivity,
  liveProviderIn,
  reachRefusal,
  claimPort,
  forceStopOwnDatabase,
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

describe('one playground per port', () => {
  it('holds the bind, answers 503 until it is handed its handler, and refuses a second claim by name', async () => {
    const free = createServer();
    const port = await new Promise<number>((done) =>
      free.listen(0, '127.0.0.1', () => done((free.address() as { port: number }).port)),
    );
    await new Promise((done) => free.close(done));
    const first = await claimPort('127.0.0.1', port);
    let server: ReturnType<typeof first.serveWith> | undefined;
    try {
      expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(503);
      await expect(claimPort('127.0.0.1', port)).rejects.toThrow(
        `a playground is already running on 127.0.0.1:${port}`,
      );
      server = first.serveWith(async () => new Response('page'));
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('page');
    } finally {
      (server ?? first.serveWith(async () => new Response('x'))).close();
    }
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
  });
});

describe('force-stopping the database this launch started', () => {
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  /** A real child of this test, and a data folder whose pid file names `named` and `folder`. */
  const setup = (named: (pid: number) => number, folder: (dir: string) => string = (dir) => dir) => {
    const dir = tmp();
    const child = spawn('sleep', ['60']);
    writeFileSync(join(dir, 'postmaster.pid'), `${named(child.pid!)}\n${folder(dir)}\n`);
    const owned = {
      pid: child.pid,
      running: () => child.exitCode === null && child.signalCode === null,
      kill: (signal: NodeJS.Signals) => child.kill(signal),
    };
    return { dir, child, owned };
  };
  it('kills its own child when the pid file confirms that child and this folder', async () => {
    const { dir, child, owned } = setup((pid) => pid);
    try {
      expect(forceStopOwnDatabase(owned, dir)).toEqual({ killed: true, why: 'killed' });
      await new Promise((done) => child.on('exit', done));
      expect(alive(child.pid!)).toBe(false);
    } finally {
      child.kill('SIGKILL');
    }
  });
  it.each([
    ['the pid file names another process', (pid: number) => pid + 1, undefined],
    ['the pid file names another data folder', (pid: number) => pid, () => tmp()],
  ])('kills nothing when %s', (why, named, folder) => {
    const { dir, child, owned } = setup(named, folder);
    try {
      expect(forceStopOwnDatabase(owned, dir)).toEqual({ killed: false, why });
      expect(alive(child.pid!)).toBe(true);
    } finally {
      child.kill('SIGKILL');
    }
  });
  it('kills nothing when there is no pid file, or the child has already exited', async () => {
    const { dir, child, owned } = setup((pid) => pid);
    try {
      rmSync(join(dir, 'postmaster.pid'));
      expect(forceStopOwnDatabase(owned, dir).killed).toBe(false);
      expect(alive(child.pid!)).toBe(true);
      child.kill('SIGKILL');
      await new Promise((done) => child.on('exit', done));
      writeFileSync(join(dir, 'postmaster.pid'), `${child.pid}\n${dir}\n`);
      expect(forceStopOwnDatabase(owned, dir).killed).toBe(false);
    } finally {
      child.kill('SIGKILL');
    }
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

describe('the real launcher, started and stopped', () => {
  it('builds the ref, serves its page and commit, plays one scripted turn, adds an invented customer, refuses a second playground, and frees its port on stop', async () => {
    const dir = tmp();
    const root = resolve(import.meta.dirname, '..', '..');
    const commit = git(root, 'rev-parse', 'HEAD');
    const port = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, '127.0.0.1', () => {
        const { port } = probe.address() as { port: number };
        probe.close(() => resolve(port));
      });
    });
    const env: NodeJS.ProcessEnv = { ...process.env, BENCH_LOCK_FILE: join(dir, 'playground.lock') };
    for (const name of LIVE_PROVIDER_VARIABLES) delete env[name];
    const launch = (onPort = port, folder = join(dir, 'pg')) =>
      spawn(
        join(root, 'node_modules', '.bin', 'tsx'),
        ['tools/bench/playground-launch.ts', '--ref', commit, '--port', String(onPort), '--folder', folder],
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
      // The lock is one per computer, so a launch on another port and in another folder is refused too, before it prepares anything.
      const second = launch(port + 1, join(dir, 'other'));
      const secondOutput: string[] = [];
      second.stderr!.on('data', (chunk) => secondOutput.push(String(chunk)));
      expect(await new Promise((resolve) => second.on('exit', resolve))).not.toBe(0);
      expect(secondOutput.join('')).toContain('a playground is already running');
      process.kill(child.pid!, 'SIGTERM');
      expect(await exit).toBe(0);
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
