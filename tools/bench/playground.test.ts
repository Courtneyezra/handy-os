/** The playground's rules, from the captain's acceptance list for the private playground (HAO-1855 plan). */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SpendGuard } from '@handy-os/evals';
import {
  IDLE_STOP_MS,
  IdleWatch,
  checkBind,
  checkoutRef,
  planInstance,
  readStagingKey,
  resetData,
  turnRefusal,
} from './playground';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const tmp = () => mkdtempSync(join(tmpdir(), 'playground-'));

describe('checkout from a named ref', () => {
  it('runs a branch in its own folder and returns the commit it holds', () => {
    const repo = tmp();
    git(repo, 'init', '-q', '-b', 'main');
    git(
      repo,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'one',
    );
    git(repo, 'branch', 'fix-branch');
    git(
      repo,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'two',
    );
    const folder = join(repo, '..', `${repo.split('/').pop()}-src`);
    const commit = checkoutRef(repo, 'fix-branch', folder);
    expect(commit).toBe(git(repo, 'rev-parse', 'fix-branch'));
    expect(git(folder, 'rev-parse', 'HEAD')).toBe(commit);
    expect(commit).not.toBe(git(repo, 'rev-parse', 'main'));
  });
  it('refuses a ref that does not exist before touching a folder', () => {
    const repo = tmp();
    git(repo, 'init', '-q', '-b', 'main');
    git(
      repo,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'one',
    );
    expect(() => checkoutRef(repo, 'no-such-branch', join(repo, 'src'))).toThrow(/no branch or commit/);
    expect(existsSync(join(repo, 'src'))).toBe(false);
  });
});

describe('where it may listen', () => {
  it.each(['127.0.0.1', 'localhost', '100.101.177.1'])('accepts %s', (host) => {
    expect(checkBind(host, '100.101.177.1')).toBe(host);
  });
  it.each(['0.0.0.0', '::', '192.168.1.20', '100.101.177.2', '10.0.0.5'])('refuses %s', (host) => {
    expect(() => checkBind(host, '100.101.177.1')).toThrow(/refusing to listen/);
  });
  it('refuses a Tailscale address when none is configured, and one outside the Tailscale range', () => {
    expect(() => checkBind('100.101.177.1', undefined)).toThrow(/refusing/);
    expect(() => checkBind('192.168.1.20', '192.168.1.20')).toThrow(/refusing/);
  });
});

describe('spend caps', () => {
  it('refuses a turn at the monthly cap and says why, but not below it', () => {
    expect(turnRefusal({ guardStopped: null, monthPence: 9_999, monthCapPence: 10_000 })).toBeNull();
    expect(turnRefusal({ guardStopped: null, monthPence: 10_000, monthCapPence: 10_000 })).toMatch(
      /monthly model cap of £100\.00/,
    );
  });
  it('refuses at a zero cap, and passes the guard its own reason through', () => {
    expect(turnRefusal({ guardStopped: null, monthPence: 0, monthCapPence: 0 })).toMatch(/monthly/);
    expect(
      turnRefusal({ guardStopped: 'day cap £20.00 reached', monthPence: 0, monthCapPence: 10_000 }),
    ).toBe('day cap £20.00 reached');
  });
  it('stops the real guard at a day cap of a fifth of the month, after a booked call', () => {
    const dir = tmp();
    const guard = SpendGuard.begin({
      runId: 'playground-test',
      kind: 'local-messaging-bench',
      projectedPence: 0,
      caps: { runPence: 2_000, dayPence: 2_000 },
      dir,
    });
    expect(guard.add(1_999).stop).toBeNull();
    const stop = guard.add(2).stop;
    expect(stop).toMatch(/£20\.00/);
    expect(turnRefusal({ guardStopped: stop, monthPence: 2_001, monthCapPence: 10_000 })).toBe(stop);
    guard.finish('test');
  });
});

describe('the staging key', () => {
  it('reads it from the CLI output and never puts it in an error', () => {
    expect(readStagingKey(() => JSON.stringify({ OPENROUTER_API_KEY: ' sk-or-test-1 ' }))).toBe(
      'sk-or-test-1',
    );
    const leaked = 'sk-or-leak-me';
    expect(() => readStagingKey(() => `{"OPENROUTER_API_KEY": "${leaked}"`)).toThrow(/could not read/);
    try {
      readStagingKey(() => `{"OPENROUTER_API_KEY": "${leaked}"`);
    } catch (error) {
      expect(String(error)).not.toContain(leaked);
    }
    expect(() => readStagingKey(() => '{}')).toThrow(/no OPENROUTER_API_KEY/);
  });
});

describe('two instances', () => {
  const running = (root: string, name: string, apiPort: number, webPort: number) => {
    mkdirSync(join(root, 'instances', name), { recursive: true });
    writeFileSync(
      join(root, 'instances', name, 'instance.json'),
      JSON.stringify({ pid: 4242, apiPort, webPort }),
    );
  };
  it('gives a fix branch its own folders and ports beside main', () => {
    const root = tmp();
    running(root, 'main', 4395, 4396);
    const fix = planInstance(root, { name: 'fix-one', apiPort: 4405, webPort: 4406 }, () => true);
    expect(fix.dataDir).toBe(join(root, 'instances', 'fix-one', 'data'));
    expect(fix.checkout).not.toBe(join(root, 'instances', 'main', 'src'));
  });
  it('refuses a name or a port a running instance holds, and ignores one that has died', () => {
    const root = tmp();
    running(root, 'main', 4395, 4396);
    expect(() => planInstance(root, { name: 'main', apiPort: 4405, webPort: 4406 }, () => true)).toThrow(
      /already running/,
    );
    expect(() => planInstance(root, { name: 'fix', apiPort: 4395, webPort: 4406 }, () => true)).toThrow(
      /port/,
    );
    expect(planInstance(root, { name: 'fix', apiPort: 4395, webPort: 4396 }, () => false).name).toBe('fix');
  });
  it('wipes only the data folder for a fresh seeded start', () => {
    const root = tmp();
    const plan = planInstance(root, { name: 'main', apiPort: 1, webPort: 2 });
    mkdirSync(plan.dataDir, { recursive: true });
    writeFileSync(join(plan.dataDir, 'chat.json'), '{}');
    mkdirSync(plan.checkout, { recursive: true });
    resetData(plan.dataDir);
    expect(existsSync(plan.dataDir)).toBe(false);
    expect(existsSync(plan.checkout)).toBe(true);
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
});
