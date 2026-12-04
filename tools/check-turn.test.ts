/**
 * Intent: the approved plan for the server that ran out of memory when three full checks started
 * together. Full lint, type check and test runs take one turn per computer, wait for 4 GB of
 * available memory, are stopped with everything they started when they overrun, are ended first when
 * memory runs out, and run unchanged on GitHub's checks and on a Mac. A stopped lint starts nothing
 * more.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { takesTurn } from './check-turn.mjs';

const here = import.meta.dirname;
const WRAPPER = join(here, 'check-turn.mjs');
const LINT = join(here, 'lint.mjs');

/** /proc/meminfo as read on the 16 GB server, with the available figure set. */
const meminfo = (availableKib: number) =>
  `MemTotal:       15985228 kB\nMemFree:          451204 kB\nMemAvailable:   ${availableKib} kB\nBuffers:          212340 kB\nCached:          3987120 kB\nSwapTotal:             0 kB\nSwapFree:              0 kB\n`;
const PLENTY = 6_807_552;
/** What the same server had left in the incident: 21 MiB. */
const ALMOST_NONE = 21_504;

let dir: string;
let started: { child: ChildProcess; ended: Promise<number | null> }[];
const at = (name: string) => join(dir, name);
const read = (name: string) => (existsSync(at(name)) ? readFileSync(at(name), 'utf8') : '');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'handy-check-turn-'));
  started = [];
  writeFileSync(at('meminfo'), meminfo(PLENTY));
});

afterEach(async () => {
  // The directory goes only once nothing can write to it: a wrapper's output closes when it and its
  // check have both ended.
  for (const { child, ended } of started) {
    child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), 5_000);
    await ended;
    clearTimeout(force);
  }
  rmSync(dir, { recursive: true, force: true });
});

/** A stand-in check: notes its start, waits to be released, notes its end. */
const held = (name: string) => [
  '/bin/sh',
  '-c',
  `echo ${name}-start >> "$1/log"; while [ ! -e "$1/release" ]; do sleep 0.05; done; echo ${name}-end >> "$1/log"`,
  name,
  dir,
];
const quick = (name: string) => ['/bin/sh', '-c', `echo ${name} >> "$1/log"`, name, dir];

function check(command: string[], settings: { turn?: boolean; limitMs?: number } = {}, overrides = {}) {
  const { env: extra = {}, ...rest } = overrides as { env?: NodeJS.ProcessEnv };
  // The environment is inherited, never written into the arguments: it can hold credentials.
  const env: NodeJS.ProcessEnv = { ...process.env, GITHUB_ACTIONS: '', HANDY_CHECK_TURN: '', ...extra };
  const request = { command, turn: settings.turn ?? true, limitMs: settings.limitMs ?? 60_000 };
  const options = { lockPath: at('lock'), meminfoPath: at('meminfo'), pollMs: 50, graceMs: 500, ...rest };
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const { runCheck } = await import(${JSON.stringify(WRAPPER)});
       process.exitCode = await runCheck(${JSON.stringify(request)}, ${JSON.stringify(options)});`,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], env },
  );
  let said = '';
  child.stderr.on('data', (chunk) => (said += chunk));
  const ended = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
  started.push({ child, ended });
  return { child, ended, said: () => said };
}

const until = (assertion: () => void) => vi.waitFor(assertion, { timeout: 20_000, interval: 25 });
const alive = (pid: number) => {
  try {
    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return false;
  }
};

describe.runIf(process.platform === 'linux')('one full check at a time on a computer', () => {
  it('a second full check starts only after the first has ended', async () => {
    const first = check(held('first'));
    await until(() => expect(read('log')).toBe('first-start\n'));
    const second = check(quick('second'));
    await until(() => expect(second.said()).toMatch(/another full check is running/));
    expect(read('log')).toBe('first-start\n');
    writeFileSync(at('release'), '');
    expect(await first.ended).toBe(0);
    expect(await second.ended).toBe(0);
    expect(read('log')).toBe('first-start\nfirst-end\nsecond\n');
  });

  it('a check killed outright takes its programs with it and frees the turn', async () => {
    const first = check(['/bin/sh', '-c', 'echo $$ > "$1/pid"; exec sleep 600', 'first', dir]);
    await until(() => expect(read('pid')).toMatch(/\n$/));
    const running = Number(read('pid'));
    first.child.kill('SIGKILL');
    await until(() => expect(alive(running)).toBe(false));
    expect(await check(quick('second')).ended).toBe(0);
    expect(read('log')).toBe('second\n');
  });

  it('a check told to stop passes that on and says so in its exit code', async () => {
    const run = check(['/bin/sh', '-c', 'echo $$ > "$1/pid"; exec sleep 600', 'run', dir]);
    await until(() => expect(read('pid')).toMatch(/\n$/));
    run.child.kill('SIGTERM');
    expect(await run.ended).toBe(143);
    await until(() => expect(alive(Number(read('pid')))).toBe(false));
  });

  it('waits for 4 GB of available memory before starting', async () => {
    writeFileSync(at('meminfo'), meminfo(ALMOST_NONE));
    const run = check(quick('ran'));
    await until(() => expect(run.said()).toMatch(/waiting for 4\.0 GB of available memory; now 0\.0 GB/));
    expect(read('log')).toBe('');
    writeFileSync(at('meminfo'), meminfo(PLENTY));
    expect(await run.ended).toBe(0);
    expect(read('log')).toBe('ran\n');
  });

  it('gives up with a plain message, running nothing, when memory never frees', async () => {
    writeFileSync(at('meminfo'), meminfo(ALMOST_NONE));
    const run = check(quick('ran'), {}, { waitMs: 300 });
    expect(await run.ended).toBe(75);
    expect(run.said()).toMatch(/gave up after .* of memory was available, under 4\.0 GB\. Nothing was run\./);
    expect(read('log')).toBe('');
  });

  it('gives up with a plain message when the turn never comes free', async () => {
    check(held('first'));
    await until(() => expect(read('log')).toBe('first-start\n'));
    const second = check(quick('second'), {}, { waitMs: 300 });
    expect(await second.ended).toBe(75);
    expect(second.said()).toMatch(/another full check still had the turn\. Nothing was run\./);
    expect(read('log')).toBe('first-start\n');
  });

  it('stops an overrunning check and everything it started, even what ignores the request', async () => {
    const script = `trap '' TERM; sleep 600 & echo $! > "$1/pid"; wait`;
    const run = check(['/bin/sh', '-c', script, 'run', dir], { limitMs: 3_000 });
    expect(await run.ended).toBe(124);
    expect(run.said()).toMatch(/still running after .*Stopping it and everything it started/);
    await until(() => expect(alive(Number(read('pid')))).toBe(false));
  });

  it('makes the check and what it starts the first to be ended when memory runs out', async () => {
    const run = check([
      '/bin/sh',
      '-c',
      'cat /proc/self/oom_score_adj > "$1/score"; cat /proc/$PPID/oom_score_adj > "$1/wrapper"',
      'run',
      dir,
    ]);
    expect(await run.ended).toBe(0);
    expect(read('score')).toBe('1000\n');
    expect(read('wrapper')).toBe(readFileSync('/proc/self/oom_score_adj', 'utf8'));
  });

  it('a run narrowed to named files does not wait for the turn', async () => {
    check(held('full'));
    await until(() => expect(read('log')).toBe('full-start\n'));
    expect(await check(quick('narrow'), { turn: false }).ended).toBe(0);
    expect(read('log')).toBe('full-start\nnarrow\n');
  });

  it.each([
    ['GitHub’s checks', { env: { GITHUB_ACTIONS: 'true' } }],
    ['a Mac', { platform: 'darwin' }],
  ])('on %s the command runs at once and as it is', async (_where, overrides) => {
    check(held('full'));
    await until(() => expect(read('log')).toBe('full-start\n'));
    writeFileSync(at('meminfo'), meminfo(ALMOST_NONE));
    const run = check(
      ['/bin/sh', '-c', 'cat /proc/self/oom_score_adj > "$1/score"; exit 3', 'run', dir],
      {},
      overrides,
    );
    expect(await run.ended).toBe(3);
    expect(run.said()).toBe('');
    expect(read('score')).toBe(readFileSync('/proc/self/oom_score_adj', 'utf8'));
  });

  it('a check run from inside a check does not wait for itself', async () => {
    const inner = `const { runCheck } = await import(${JSON.stringify(WRAPPER)});
      process.exitCode = await runCheck({ command: ['/bin/true'], turn: true, limitMs: 60000 },
        { lockPath: ${JSON.stringify(at('lock'))}, waitMs: 300 });`;
    const outer = check([process.execPath, '--input-type=module', '-e', inner]);
    expect(await outer.ended).toBe(0);
  });
});

describe('which runs take the turn', () => {
  it('only a lint or test run narrowed to named files skips it', () => {
    expect(takesTurn('lint', [])).toBe(true);
    expect(takesTurn('test', [])).toBe(true);
    expect(takesTurn('test', ['--reporter=dot'])).toBe(true);
    expect(takesTurn('test', [LINT])).toBe(false);
    expect(takesTurn('lint', [LINT, '--fix'])).toBe(false);
    expect(takesTurn('test', [here])).toBe(true);
    expect(takesTurn('test', ['quote'])).toBe(true);
    expect(takesTurn('typecheck', [LINT])).toBe(true);
  });
});

describe('pnpm lint', () => {
  /** Runs lint.mjs against a stand-in ESLint that notes each start and then ends as told. */
  async function lint(ending: string, args: string[] = []) {
    mkdirSync(at('node_modules/eslint/bin'), { recursive: true });
    writeFileSync(
      at('node_modules/eslint/bin/eslint.js'),
      `require('node:fs').appendFileSync('log', process.argv.slice(2).join(' ') + '\\n'); ${ending};`,
    );
    const child = spawn(process.execPath, [LINT, ...args], { cwd: dir, stdio: 'ignore' });
    return new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
  }

  it('starts nothing more once its first half was ended by a signal', async () => {
    expect(await lint(`process.kill(process.pid, 'SIGKILL')`)).toBe(137);
    expect(read('log')).toBe('apps --max-warnings 0\n');
  });

  it('still runs the second half after the first only found faults', async () => {
    expect(await lint('process.exit(1)')).toBe(1);
    expect(read('log')).toBe('apps --max-warnings 0\n. --ignore-pattern apps/** --max-warnings 0\n');
  });

  it('lints named files in one run and nothing else', async () => {
    expect(await lint('process.exit(0)', ['tools/lint.mjs'])).toBe(0);
    expect(read('log')).toBe('tools/lint.mjs --max-warnings 0\n');
  });
});
