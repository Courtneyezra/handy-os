import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { main } from './baseline-cli';
import { BASELINES_FILE } from './baselines';
import { loadFixtures } from './fixtures';
import { labelTrial } from './label-trial';
import { runSuite } from './suite';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each([false, true])('reads a report relative to INIT_CWD and rejects stopped=%s', async (stopped) => {
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.baseline-test-'));
  try {
    const report = await runSuite({
      suite: 'router',
      fixtures: loadFixtures('router').fixtures.slice(0, 1),
      agent: (f, c) => labelTrial('router', f, c.trial),
      k: 1,
      mode: 'live',
    });
    if (stopped) report.stopped = 'next fixture did not fit';
    fs.writeFileSync(path.join(dir, 'router.report.json'), JSON.stringify(report));
    vi.stubEnv('INIT_CWD', dir);
    const write = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    if (stopped) {
      expect(() => main(['router.report.json'])).toThrow(/next fixture did not fit/);
      expect(write).not.toHaveBeenCalled();
    } else {
      expect(main(['router.report.json'], () => new Date('2026-10-18'))).toBe(0);
      expect(write).toHaveBeenCalledWith(BASELINES_FILE, expect.any(String));
      const saved = JSON.parse(String(write.mock.calls[0]![1]));
      expect(saved.suites.router.pass_rate).toBe(1);
    }
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
