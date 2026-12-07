// `pnpm lint`, `pnpm typecheck` and `pnpm test` come through here. Several working copies share one
// computer, and full checks started together have used up its memory, so on Linux a full check takes
// the computer's one turn, waits for free memory, is stopped if it overruns, and is what the system
// ends first when memory runs out. On GitHub's checks and without these Linux features, the command
// runs as it is.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const MINUTE = 60_000;

export const CHECKS = {
  lint: { command: [process.execPath, 'tools/lint.mjs'], limitMs: 20 * MINUTE, narrows: true },
  typecheck: { command: [process.execPath, 'tools/typecheck.mjs'], limitMs: 20 * MINUTE, narrows: false },
  // A full test run takes over an hour on a two-processor machine (GitHub's checks split it into
  // parts), so 20 minutes would stop every healthy one.
  test: { command: ['vitest', 'run', '--maxWorkers=2'], limitMs: 75 * MINUTE, narrows: true },
};

const DEFAULTS = {
  // A fixed path, not the temporary directory: that can differ between two shells on one computer.
  lockPath: '/tmp/handy-os-check.lock',
  meminfoPath: '/proc/meminfo',
  minAvailableMiB: 4096,
  waitMs: 30 * MINUTE,
  pollMs: 5_000,
  graceMs: 10_000,
  platform: process.platform,
  env: process.env,
};

/** Set for everything a check starts, so a check run from inside one does not wait for itself. */
const HOLDING = 'HANDY_CHECK_TURN';
const GAVE_UP = 75;
const OVERRAN = 124;
const FIRST_TO_END = '1000';

/** A run narrowed to named files is a quick check; anything else could cover the whole project. */
export function takesTurn(name, extras) {
  const named = extras.filter((arg) => !arg.startsWith('-'));
  const isFile = (path) => fs.statSync(path, { throwIfNoEntry: false })?.isFile() === true;
  return !(CHECKS[name].narrows && named.length > 0 && named.every(isFile));
}

const say = (text) => process.stderr.write(`check: ${text}\n`);
const exitCode = (code, signal) => (signal ? 128 + os.constants.signals[signal] : (code ?? 1));
const minutes = (ms) => `${Math.round((ms / MINUTE) * 10) / 10} minutes`;
const gigabytes = (mib) => `${(mib / 1024).toFixed(1)} GB`;

function availableMiB(meminfoPath) {
  try {
    const kib = /^MemAvailable:\s+(\d+) kB$/m.exec(fs.readFileSync(meminfoPath, 'utf8'))?.[1];
    return kib === undefined ? null : Number(kib) / 1024;
  } catch {
    return null;
  }
}

function supported({ platform, env, meminfoPath }) {
  if (env.GITHUB_ACTIONS === 'true' || platform !== 'linux') return false;
  return availableMiB(meminfoPath) !== null && spawnSync('flock', ['--version'], { env }).status === 0;
}

function openLock(path) {
  try {
    fs.writeFileSync(path, '', { flag: 'wx', mode: 0o644 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  // Read only: flock needs no more, and another account on this computer can then share the file.
  return fs.openSync(path, 'r');
}

/** flock(1) locks the open file behind our descriptor, so the lock outlives flock and dies with us. */
function lock(fd, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn('flock', ['--exclusive', ...args, '3'], {
      env,
      stdio: ['ignore', 'ignore', 'inherit', fd],
    });
    child.on('error', reject);
    child.on('exit', (code) => resolve(code === 0));
  });
}

/** Returns the held lock's descriptor, or null after giving up. */
async function waitForTurn({ lockPath, meminfoPath, minAvailableMiB, waitMs, pollMs, env }) {
  const deadline = Date.now() + waitMs;
  const remaining = () => Math.max(deadline - Date.now(), 0);
  const giveUp = (why) => {
    say(`gave up after ${minutes(waitMs)}: ${why}. Nothing was run.`);
    say('Do not retry in a loop. Run it again later, or push and let GitHub’s checks run it.');
    return null;
  };

  const fd = openLock(lockPath);
  if (!(await lock(fd, ['--nonblock'], env))) {
    say(`another full check is running on this computer. Waiting up to ${minutes(waitMs)} for the turn.`);
    if (!(await lock(fd, ['--timeout', String(remaining() / 1000)], env))) {
      return giveUp('another full check still had the turn');
    }
  }
  // Memory is read while holding the turn, so two waiting checks cannot both see the same free memory.
  let told = false;
  for (;;) {
    const free = availableMiB(meminfoPath);
    if (free >= minAvailableMiB) return fd;
    if (remaining() === 0) {
      return giveUp(`only ${gigabytes(free)} of memory was available, under ${gigabytes(minAvailableMiB)}`);
    }
    if (!told) {
      say(`waiting for ${gigabytes(minAvailableMiB)} of available memory; now ${gigabytes(free)}.`);
      told = true;
    }
    await pause(Math.min(pollMs, remaining()));
  }
}

// SIGKILL on the wrapper cannot be caught, so the check's own process group watches a pipe the wrapper
// holds open and ends itself when it closes. The shell starts that watcher before it becomes the check,
// leaving no moment in which the wrapper can die and the check run on. The watcher must outlive a
// request to stop, and must not hold the lock.
const WATCHED = '(trap "" HUP INT TERM; read -r _ <&4; kill -KILL 0) >/dev/null 2>&1 3<&- & exec "$@" 4<&-';

/** Starts the child with the highest out-of-memory score; its own children inherit it. */
function spawnFirstToEnd(command, args, options) {
  const own = '/proc/self/oom_score_adj';
  const before = fs.readFileSync(own, 'utf8').trim();
  fs.writeFileSync(own, FIRST_TO_END);
  try {
    return spawn(command, args, options);
  } finally {
    fs.writeFileSync(own, before);
  }
}

const signalGroup = (leader, signal) => {
  try {
    process.kill(-leader, signal);
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
};

/** Runs the command in its own process group and leaves nothing of that group behind. */
function supervise([command, ...args], limitMs, fd, { env, graceMs }) {
  return new Promise((resolve) => {
    let child;
    let overran = false;
    let stopped = null;
    let force;
    const stop = (signal) => {
      signalGroup(child.pid, signal);
      force ??= setTimeout(() => signalGroup(child.pid, 'SIGKILL'), graceMs);
    };
    const forward = (signal) => {
      stopped = signal;
      stop(signal);
    };
    // Listening before the check starts: a signal in between would end this process and not the check.
    // Its handler runs only once everything below has been set up.
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    for (const signal of signals) process.on(signal, forward);

    child = spawnFirstToEnd('/bin/sh', ['-c', WATCHED, 'check', command, ...args], {
      detached: true,
      // The check holds the lock too, so the turn stays taken for as long as it is using memory.
      stdio: ['ignore', 'inherit', 'inherit', fd ?? 'ignore', 'pipe'],
      env: fd === null ? env : { ...env, [HOLDING]: '1' },
    });
    const unlisten = () => signals.forEach((signal) => process.off(signal, forward));
    child.on('error', (error) => {
      unlisten();
      say(`could not start ${command}: ${error.message}`);
      resolve(1);
    });
    if (child.pid === undefined) return;

    const limit = setTimeout(() => {
      overran = true;
      say(`still running after ${minutes(limitMs)}. Stopping it and everything it started.`);
      stop('SIGTERM');
    }, limitMs);

    child.on('exit', (code, signal) => {
      clearTimeout(limit);
      clearTimeout(force);
      unlisten();
      signalGroup(child.pid, 'SIGKILL');
      child.stdio[4].destroy();
      if (overran) return resolve(OVERRAN);
      if (stopped) return resolve(exitCode(null, stopped));
      if (signal) {
        say(`ended by ${signal}, as happens when memory runs out. It is not run again.`);
      }
      resolve(exitCode(code, signal));
    });
  });
}

/** Resolves to the exit code the command should end with. */
export async function runCheck({ command, limitMs, turn }, overrides = {}) {
  const options = { ...DEFAULTS, ...overrides };
  if (options.env[HOLDING] || !supported(options)) {
    const [program, ...args] = command;
    const result = spawnSync(program, args, { stdio: 'inherit', env: options.env });
    if (result.error) say(`could not start ${program}: ${result.error.message}`);
    return exitCode(result.status, result.signal);
  }
  if (!turn) return supervise(command, limitMs, null, options);
  const fd = await waitForTurn(options);
  if (fd === null) return GAVE_UP;
  try {
    return await supervise(command, limitMs, fd, options);
  } finally {
    fs.closeSync(fd);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const [name, ...extras] = process.argv.slice(2);
  const check = CHECKS[name];
  if (!check) {
    say(`name one of: ${Object.keys(CHECKS).join(', ')}`);
    process.exit(2);
  }
  process.exitCode = await runCheck({
    command: [...check.command, ...extras],
    limitMs: check.limitMs,
    turn: takesTurn(name, extras),
  });
}
