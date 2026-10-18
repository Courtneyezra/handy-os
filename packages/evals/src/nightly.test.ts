import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { main } from './nightly';
import { loadFixtures } from './fixtures';
import { labelTrial } from './label-trial';
import { bindAgents, DEFAULT_AGENT_MODULE } from './binding';
import { readLedger } from './spend-guard';

vi.mock('./binding', async (original) => ({
  ...(await original<typeof import('./binding')>()),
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
    vi.stubEnv('ANTHROPIC_API_KEY', 'test');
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
