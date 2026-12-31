/** The playground's rules, from the captain's acceptance list for the private playground (HAO-1855 plan). */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  IDLE_STOP_MS,
  IdleWatch,
  LIVE_PROVIDER_VARIABLES,
  builtPage,
  countsAsActivity,
  liveProviderIn,
  reachRefusal,
  claimPort,
  playgroundEnv,
} from './playground';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
const tmp = () => mkdtempSync(join(tmpdir(), 'playground-'));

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

describe('the environment the playground starts with', () => {
  it('keeps the shell variables and the settings, and no credential', () => {
    const shell = {
      PATH: '/usr/bin',
      HOME: '/home/someone',
      OPENROUTER_API_KEY: 'sk-or-x',
      ANTHROPIC_API_KEY: 'sk-ant-x',
      GITHUB_TOKEN: 'ghp_x',
      NPM_TOKEN: 'npm_x',
      AWS_SECRET_ACCESS_KEY: 'aws_x',
      DATABASE_URL: 'postgres://prod',
    };
    expect(playgroundEnv(shell, { BENCH_PLAYGROUND: '1' })).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/someone',
      BENCH_PLAYGROUND: '1',
    });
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
  it('builds the current checkout without touching it, serves its page and commit, plays one scripted turn, adds an invented customer, refuses a second playground, and frees its port on stop', async () => {
    const dir = tmp();
    const root = resolve(import.meta.dirname, '..', '..');
    const commit = git(root, 'rev-parse', 'HEAD');
    const branch = git(root, 'branch', '--show-current') || 'a detached commit';
    const before = git(root, 'status', '--porcelain');
    const modified = before !== '';
    const port = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, '127.0.0.1', () => {
        const { port } = probe.address() as { port: number };
        probe.close(() => resolve(port));
      });
    });
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir };
    for (const name of LIVE_PROVIDER_VARIABLES) delete env[name];
    const launch = (onPort = port, folder = join(dir, 'pg'), more: NodeJS.ProcessEnv = {}) =>
      spawn(
        join(root, 'node_modules', '.bin', 'tsx'),
        ['tools/bench/playground-launch.ts', '--port', String(onPort), '--folder', folder],
        { cwd: root, env: { ...env, ...more }, detached: true },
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
      expect(output.join('')).toContain(
        `at ${commit.slice(0, 9)}${modified ? ' with local changes' : ''} on ${origin}/chat/`,
      );
      const page = await (await fetch(`${origin}/chat/`)).text();
      expect(page).toMatch(/<script[^>]+src="\/assets\//);
      const state = (await (await fetch(`${origin}/__bench/state`)).json()) as {
        playground: { commit: string; ref: string };
      };
      expect(state.playground).toEqual(expect.objectContaining({ commit, ref: branch, modified }));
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
      // A lock marker inherited from the launch's own parent does not skip the lock, whatever it names.
      const forged = `${join(dir, '.handy-playground.lock')}:${process.pid}`;
      const second = launch(port + 1, join(dir, 'other'), { BENCH_LOCKED_BY: forged });
      const secondOutput: string[] = [];
      second.stderr!.on('data', (chunk) => secondOutput.push(String(chunk)));
      expect(await new Promise((resolve) => second.on('exit', resolve))).not.toBe(0);
      expect(secondOutput.join('')).toContain('a playground is already running');
      process.kill(child.pid!, 'SIGTERM');
      expect(await exit).toBe(0);
      await expect(fetch(`${origin}/__bench/fixture`)).rejects.toThrow();
      // Nothing in the checkout was checked out, reset, cleaned or written.
      expect(git(root, 'status', '--porcelain')).toBe(before);
      expect(git(root, 'rev-parse', 'HEAD')).toBe(commit);
    } finally {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  }, 1_500_000);
});

describe('the launcher without its own server', () => {
  it('is not ready when another process answers on the port, and says nothing is running', async () => {
    const root = resolve(import.meta.dirname, '..', '..');
    const decoy = createHttpServer((_, res) => res.end('{"businessId":"x","launch":null}'));
    await new Promise<void>((done) => decoy.listen(0, '127.0.0.1', () => done()));
    const { port } = decoy.address() as { port: number };
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: tmp() };
    for (const name of LIVE_PROVIDER_VARIABLES) delete env[name];
    const output: string[] = [];
    const child = spawn(
      join(root, 'node_modules', '.bin', 'tsx'),
      ['tools/bench/playground-launch.ts', '--port', String(port), '--folder', join(tmp(), 'pg')],
      { cwd: root, env, detached: true },
    );
    child.stdout.on('data', (chunk) => output.push(String(chunk)));
    child.stderr.on('data', (chunk) => output.push(String(chunk)));
    try {
      expect(await new Promise((done) => child.on('exit', done))).not.toBe(0);
      expect(output.join('')).not.toContain('playground: ');
    } finally {
      decoy.close();
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  }, 600_000);
});

describe('the playground build', () => {
  it('writes only inside the playground folder, cache included', async () => {
    const folder = join(tmp(), 'owned');
    process.env.BENCH_WEB_DIR = join(folder, 'web');
    vi.resetModules();
    try {
      const config = (await import('./vite.config')).default as {
        cacheDir?: string;
        build?: { outDir?: string };
      };
      expect(config.build?.outDir).toBe(join(folder, 'web'));
      expect(config.cacheDir).toBe(join(folder, 'cache'));
    } finally {
      delete process.env.BENCH_WEB_DIR;
    }
  });
});
