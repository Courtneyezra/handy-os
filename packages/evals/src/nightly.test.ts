import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { main } from './nightly';
import { loadFixtures } from './fixtures';
import { labelTrial } from './label-trial';
import { bindAgents, DEFAULT_AGENT_MODULE } from './binding';
import type * as Binding from './binding';
import * as guarded from './guarded-run';
import { readBaselines, withFloors } from './baselines';
import type { SuiteReport } from './suite';
import { readLedger } from './spend-guard';

vi.mock('./binding', async (original) => ({
  ...(await original<typeof Binding>()),
  bindAgents: vi.fn(async () =>
    Object.fromEntries(
      ['router', 'scoping', 'gate', 'quote', 'n1', 'adversarial'].map((suite) => [
        suite,
        (fixture: never, context: { trial: number }) => ({
          ...labelTrial(suite as 'router', fixture, context.trial),
          spentPence: 5,
        }),
      ]),
    ),
  ),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('runs priority fixtures within unchanged caps and reports omitted trials', async () => {
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.nightly-test-'));
  try {
    vi.stubEnv('EVAL_SPEND_DIR', path.join(dir, 'spend'));
    vi.stubEnv('OPENROUTER_API_KEY', 'test');
    vi.stubEnv('LANGFUSE_PUBLIC_KEY', '');
    vi.stubEnv('LANGFUSE_SECRET_KEY', '');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const code = await main(['--out', path.join(dir, 'reports')]);
    expect(code).toBe(3);
    const starts = readLedger(path.join(dir, 'spend')).filter((line) => line.t === 'start');
    expect(starts.length).toBeGreaterThan(1);
    expect(
      starts.every(
        (line) => line.projectedPence <= 500 && line.runCapPence === 500 && line.dayCapPence === 2000,
      ),
    ).toBe(true);
    expect(
      readLedger(path.join(dir, 'spend'))
        .filter((line) => line.t === 'spend')
        .reduce((n, line) => n + line.pence, 0),
    ).toBeLessThanOrEqual(2000);
    const calls = vi.mocked(bindAgents).mock.calls;
    expect(calls[0]![0]).toBe(DEFAULT_AGENT_MODULE);
    expect(fs.existsSync(DEFAULT_AGENT_MODULE)).toBe(true);
    const ids = starts.map((line) => line.runId);
    const priority = ['router', 'scoping', 'gate', 'quote', 'n1', 'adversarial'].flatMap((suite) =>
      loadFixtures(suite as 'router').fixtures.filter(
        (f) => suite === 'adversarial' || f.suite === 'regression',
      ),
    );
    expect(
      ids
        .slice(0, Math.min(priority.length, ids.length))
        .every((id) => priority.some((f) => id.endsWith(f.id))),
    ).toBe(true);
    expect(log.mock.calls.some(([line]) => String(line).startsWith('SKIPPED '))).toBe(true);
    expect(fs.readdirSync(path.join(dir, 'reports')).length).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(dir, 'spend', 'run.lock'))).toBe(false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it.each(['budget', 'guard'] as const)(
  'marks omitted fixtures stopped on the %s skip path',
  async (branch) => {
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.nightly-test-'));
    try {
      vi.stubEnv('EVAL_SPEND_DIR', path.join(dir, 'spend'));
      vi.stubEnv('LANGFUSE_PUBLIC_KEY', '');
      vi.stubEnv('LANGFUSE_SECRET_KEY', '');
      vi.spyOn(console, 'log').mockImplementation(() => {});
      if (branch === 'guard') vi.spyOn(guarded, 'beginGuard').mockReturnValueOnce(null);
      else
        vi.mocked(bindAgents).mockResolvedValueOnce({
          router: (f, c) => ({ ...labelTrial('router', f, c.trial), spentPence: 0 }),
        });
      expect(await main(['--mode', 'live', '--suite', 'router', '--max-day-gbp', '0.25', '--out', dir])).toBe(
        3,
      );
      const report = JSON.parse(fs.readFileSync(path.join(dir, 'router.report.json'), 'utf8')) as SuiteReport;
      expect(report.cases).toHaveLength(branch === 'budget' ? 1 : 0);
      if (branch === 'budget') expect(report.cases[0]!.trials).toHaveLength(5);
      expect(report.stopped).toMatch(
        branch === 'budget' ? /trials did not fit/ : /trials refused by spend guard/,
      );
      const omitted = loadFixtures('router').fixtures.filter((f) => !report.cases.some((c) => c.id === f.id));
      expect(omitted.some((f) => report.stopped!.includes(f.id))).toBe(true);
      expect(() => withFloors(readBaselines(), report, '2026-10-18')).toThrow(/stopped report/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
