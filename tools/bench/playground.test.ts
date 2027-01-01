/** The playground's rules, from the captain's acceptance list for the private playground (HAO-1855 plan). */
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { RUN_POSTGRES } from '@handy-os/db/testing';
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
  claimFolder,
  buildPaths,
  OWNER_MARK,
} from './playground';

// The test run's one PostgreSQL server: the playground makes its database there and drops it on exit.
const serverUrl = ((await (await fetch(process.env[RUN_POSTGRES]!)).json()) as { url: string }).url;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
const made: string[] = [];
const tmp = () => {
  const folder = mkdtempSync(join(tmpdir(), 'playground-'));
  made.push(folder);
  return folder;
};
// Every folder a test made is removed, and the run fails if one is still there.
afterAll(() => {
  for (const folder of made) rmSync(folder, { recursive: true, force: true });
  expect(made.filter((folder) => existsSync(folder))).toEqual([]);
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
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, BENCH_POSTGRES_URL: serverUrl };
    for (const name of LIVE_PROVIDER_VARIABLES) delete env[name];
    const launch = (onPort = port, folder = join(dir, 'pg with space'), more: NodeJS.ProcessEnv = {}) =>
      spawn('sh', ['tools/bench/playground.sh', '--port', String(onPort), '--folder', folder], {
        cwd: root,
        env: { ...env, ...more },
        detached: true,
      });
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
      // A folder name with a space stays one folder: the page is built in it and nothing is written beside it.
      expect(existsSync(join(dir, 'pg with space', 'web', 'chat', 'index.html'))).toBe(true);
      expect(readdirSync(dir).filter((name) => name.includes('%'))).toEqual([]);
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
      const second = launch(port + 1, join(dir, 'other'));
      const secondOutput: string[] = [];
      second.stderr!.on('data', (chunk) => secondOutput.push(String(chunk)));
      expect(await new Promise((resolve) => second.on('exit', resolve))).not.toBe(0);
      expect(existsSync(join(dir, 'other'))).toBe(false);
      // The pid started is the server's (flock -F execs in place): a signal to it reaches the drain, and the lock goes with it.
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
      'sh',
      ['tools/bench/playground.sh', '--port', String(port), '--folder', join(tmp(), 'pg')],
      {
        cwd: root,
        env,
        detached: true,
      },
    );
    child.stdout.on('data', (chunk) => output.push(String(chunk)));
    child.stderr.on('data', (chunk) => output.push(String(chunk)));
    try {
      expect(await new Promise((done) => child.on('exit', done))).not.toBe(0);
      expect(output.join('')).not.toMatch(/playground: .* at [0-9a-f]{9}/);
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
    const folder = claimFolder(join(tmp(), 'owned with space'), resolve(import.meta.dirname, '..', '..'));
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
  it('refuses a build folder the playground did not mark, so nothing outside it is emptied', () => {
    const unmarked = tmp();
    expect(() => buildPaths(join(unmarked, 'web'))).toThrow('was not made by the playground');
    expect(readdirSync(unmarked)).toEqual([]);
  });
});

describe('the folder the playground builds in', () => {
  const checkout = resolve(import.meta.dirname, '..', '..');
  it('creates and marks a new folder, and reuses one it marked', () => {
    const folder = join(tmp(), 'a', 'pg');
    expect(claimFolder(folder, checkout)).toBe(folder);
    expect(existsSync(join(folder, OWNER_MARK))).toBe(true);
    expect(claimFolder(folder, checkout)).toBe(folder);
  });
  it('refuses an existing folder it did not make, and leaves every file in it', () => {
    const folder = tmp();
    writeFileSync(join(folder, 'notes.txt'), 'mine');
    mkdirSync(join(folder, 'web'));
    expect(() => claimFolder(folder, checkout)).toThrow('was not made by the playground');
    expect(readdirSync(folder).sort()).toEqual(['notes.txt', 'web']);
    expect(readFileSync(join(folder, 'notes.txt'), 'utf8')).toBe('mine');
  });
  it('refuses the checkout and a folder that holds it', () => {
    expect(() => claimFolder(checkout, checkout)).toThrow('is or holds the checkout');
    expect(() => claimFolder(dirname(checkout), checkout)).toThrow('is or holds the checkout');
  });
  it('refuses a link inside its folder, so the build never empties anything outside it', () => {
    const outside = tmp();
    writeFileSync(join(outside, 'keep.txt'), 'x');
    const folder = join(tmp(), 'pg');
    claimFolder(folder, checkout);
    symlinkSync(outside, join(folder, 'web'));
    expect(() => claimFolder(folder, checkout)).toThrow('is a link');
    expect(readdirSync(outside)).toEqual(['keep.txt']);
  });
});

describe('the launcher before anything exists', () => {
  const root = resolve(import.meta.dirname, '..', '..');
  const run = (home: string, folder: string, more: NodeJS.ProcessEnv = {}, port = 4396) => {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, ...more };
    for (const name of LIVE_PROVIDER_VARIABLES) if (!(name in more)) delete env[name];
    return spawn('sh', ['tools/bench/playground.sh', '--port', String(port), '--folder', folder], {
      cwd: root,
      env,
      detached: true,
    });
  };
  it('refuses while another process holds the lock, creates nothing, and exits 75', async () => {
    const home = tmp();
    const holder = spawn('flock', ['-n', join(home, '.handy-playground.lock'), 'sleep', '600'], {
      detached: true,
    });
    try {
      await new Promise((r) => setTimeout(r, 1000));
      const folder = join(home, 'pg');
      const output: string[] = [];
      const second = run(home, folder);
      second.stderr!.on('data', (chunk) => output.push(String(chunk)));
      expect(await new Promise((done) => second.on('exit', done))).toBe(75);
      expect(readdirSync(home)).toEqual(['.handy-playground.lock']);
    } finally {
      process.kill(-holder.pid!, 'SIGKILL');
    }
  });
  it('hands the server an environment with no credential of the caller, and what it needs', async () => {
    const home = tmp();
    const stubs = tmp();
    const seen = join(home, 'seen.txt');
    writeFileSync(join(stubs, 'node'), `#!/bin/sh\nenv > "${seen}"\n`, { mode: 0o755 });
    const child = run(home, join(home, 'pg'), {
      PATH: `${stubs}:${process.env.PATH}`,
      OPENROUTER_API_KEY: 'sk-or-caller',
      GITHUB_TOKEN: 'ghp-caller',
      RAILWAY_TOKEN: 'rw-caller',
      TERM: 'xterm',
      LANG: 'C.UTF-8',
    });
    expect(await new Promise((done) => child.on('exit', done))).toBe(0);
    const names = readFileSync(seen, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('=')[0] ?? '');
    // The shell the stub runs in adds its own bookkeeping variables; everything else is the allowlist.
    expect(names.filter((n) => !['PWD', 'OLDPWD', 'SHLVL', '_'].includes(n)).sort()).toEqual([
      'HOME',
      'LANG',
      'PATH',
      'TERM',
    ]);
  });
  it('runs nothing before the lock, so no process but the locked one ever sees the caller environment', async () => {
    const home = tmp();
    const stubs = tmp();
    const calls = join(home, 'calls.txt');
    writeFileSync(join(stubs, 'flock'), `#!/bin/sh\necho "CALL $*" >> "${calls}"\nenv >> "${calls}"\n`, {
      mode: 0o755,
    });
    const child = run(home, join(home, 'pg'), {
      PATH: `${stubs}:${process.env.PATH}`,
      OPENROUTER_API_KEY: 'sk-or-caller',
      GITHUB_TOKEN: 'ghp-caller',
    });
    expect(await new Promise((done) => child.on('exit', done))).toBe(0);
    const record = readFileSync(calls, 'utf8');
    expect(record.match(/^CALL /gm)).toHaveLength(1);
    expect(record).toContain('CALL -n -F -E 75');
    expect(record).not.toMatch(/sk-or-caller|ghp-caller/);
  });
  it('changes into the checkout it is in, whatever CDPATH names', async () => {
    const home = tmp();
    const stubs = tmp();
    const decoy = tmp();
    mkdirSync(join(decoy, 'tools', 'bench'), { recursive: true });
    const where = join(home, 'where.txt');
    writeFileSync(join(stubs, 'flock'), `#!/bin/sh\npwd -P > "${where}"\n`, { mode: 0o755 });
    const child = run(home, join(home, 'pg'), { PATH: `${stubs}:${process.env.PATH}`, CDPATH: decoy });
    expect(await new Promise((done) => child.on('exit', done))).toBe(0);
    expect(readFileSync(where, 'utf8').trim()).toBe(realpathSync(root));
  });
  it('runs nothing outside env -i, the script folder lookup included', async () => {
    const home = tmp();
    const stubs = tmp();
    const calls = join(home, 'calls.txt');
    writeFileSync(join(stubs, 'dirname'), `#!/bin/sh\nenv >> "${calls}"\necho tools/bench\n`, {
      mode: 0o755,
    });
    writeFileSync(join(stubs, 'flock'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const child = run(home, join(home, 'pg'), {
      PATH: `${stubs}:${process.env.PATH}`,
      OPENROUTER_API_KEY: 'sk-or-caller',
    });
    expect(await new Promise((done) => child.on('exit', done))).toBe(0);
    expect(existsSync(calls)).toBe(false);
  });
  it('gives the server the allowlisted variables it was started with, copied before any is unset', async () => {
    const root = resolve(import.meta.dirname, '..', '..');
    const home = tmp();
    const probe = join(home, 'probe.mjs');
    const seen = join(home, 'env.json');
    writeFileSync(
      probe,
      `import { writeFileSync } from 'node:fs';\nprocess.on('exit', () => writeFileSync(${JSON.stringify(seen)}, JSON.stringify(process.env)));\n`,
    );
    const decoy = createHttpServer((_, res) => res.end('{}'));
    await new Promise<void>((done) => decoy.listen(0, '127.0.0.1', () => done()));
    const { port } = decoy.address() as { port: number };
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: home,
      NODE_OPTIONS: `--import ${probe}`,
      GITHUB_TOKEN: 'ghp-caller',
    };
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        'tools/bench/playground-launch.ts',
        '--port',
        String(port),
        '--folder',
        join(home, 'pg'),
      ],
      { cwd: root, env, detached: true, stdio: 'ignore' },
    );
    try {
      await new Promise((done) => child.on('exit', done));
      const final = JSON.parse(readFileSync(seen, 'utf8')) as Record<string, string>;
      expect(final.PATH).toBe(process.env.PATH);
      expect(final.HOME).toBe(home);
      expect(final.BENCH_PLAYGROUND).toBe('1');
      expect(final.GITHUB_TOKEN).toBeUndefined();
    } finally {
      decoy.close();
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  }, 600_000);

  const freePort = () =>
    new Promise<number>((done) => {
      const probe = createServer().listen(0, '127.0.0.1', () => {
        const { port } = probe.address() as { port: number };
        probe.close(() => done(port));
      });
    });

  it('a start that fails after the database opens drops the database it made', async () => {
    const root = resolve(import.meta.dirname, '..', '..');
    const home = tmp();
    const folder = join(home, 'pg');
    // The first write of the seed fails, which happens after the database is up and migrated.
    const failing = join(home, 'fail-seed.mjs');
    const pgPath = createRequire(join(root, 'tools', 'bench', 'x.ts')).resolve('pg');
    writeFileSync(
      failing,
      [
        `import pg from ${JSON.stringify(pathToFileURL(pgPath).href)};`,
        'for (const target of [pg.Pool.prototype, pg.Client.prototype]) {',
        '  const query = target.query;',
        '  target.query = function (...args) {',
        "    const text = typeof args[0] === 'string' ? args[0] : args[0]?.text;",
        "    if (/insert into \"?businesses\"?/i.test(text ?? '')) throw new Error('forced startup failure');",
        '    return query.apply(this, args);',
        '  };',
        '}',
      ].join('\n'),
    );
    const port = await freePort();
    const output: string[] = [];
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        '--import',
        pathToFileURL(failing).href,
        'tools/bench/playground-launch.ts',
        '--port',
        String(port),
        '--folder',
        folder,
      ],
      {
        cwd: root,
        env: { PATH: process.env.PATH, HOME: home, BENCH_POSTGRES_URL: serverUrl },
        detached: true,
      },
    );
    child.stdout!.on('data', (chunk) => output.push(String(chunk)));
    child.stderr!.on('data', (chunk) => output.push(String(chunk)));
    try {
      expect(await new Promise((done) => child.on('exit', done)), output.join('')).toBe(1);
      // The seed's query fails, and the database layer reports it by its statement.
      expect(output.join('')).toContain('Failed query: insert into "businesses"');
      const name = /playground database: (playground_\w+)/.exec(output.join(''))?.[1];
      expect(name, output.join('')).toBeDefined();
      const client = new pg.Client({ connectionString: serverUrl });
      await client.connect();
      try {
        expect((await client.query('select 1 from pg_database where datname = $1', [name])).rowCount).toBe(0);
      } finally {
        await client.end();
      }
    } finally {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  }, 900_000);
});
