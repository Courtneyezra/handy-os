import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ModelClient } from '@handy-os/agents';
import type { SpendGuard } from '@handy-os/evals';
import type * as ConversationRun from '../conversations/run';
import type * as ConversationScenario from '../conversations/scenario';
import { runScenario, type ScenarioResult } from '../conversations/run';
import { loadScenarios, type Scenario } from '../conversations/scenario';
import { playGolden } from './golden';
import { goldenSetRun } from './cli';

vi.mock('../conversations/run', async (importOriginal) => ({
  ...(await importOriginal<typeof ConversationRun>()),
  runScenario: vi.fn(),
}));
vi.mock('../conversations/scenario', async (importOriginal) => ({
  ...(await importOriginal<typeof ConversationScenario>()),
  loadScenarios: vi.fn(),
}));

it('waits for other lanes and retains their results after a runner rejects', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'golden-lanes-'));
  const chosen = [{ id: 'first' }, { id: 'second' }] as Scenario[];
  const finished: ScenarioResult = {
    id: 'second',
    title: 'second',
    status: 'passed',
    reason: null,
    paths: [],
    checks: { passed: 0, total: 0 },
    judge: { mean: null, min: null },
    spentPence: 0,
  };
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.mocked(loadScenarios).mockReturnValue(chosen);
  vi.mocked(runScenario).mockImplementation(async (scenario) => {
    if (scenario.id === 'first') throw new Error('cleanup failed');
    await pending;
    return finished;
  });
  let settled = false;
  const run = playGolden({
    runId: 'test',
    guard: { spentPence: 0, add: () => ({ stop: null }) } as unknown as SpendGuard,
    inner: {} as ModelClient,
    only: chosen.map((s) => s.id),
    concurrency: 2,
    out: dir,
    capPence: 100,
    open: new Set(),
    log: () => {},
  }).then((value) => {
    settled = true;
    return value;
  });
  try {
    await vi.waitFor(() => expect(runScenario).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    const value = await run;
    expect(value.report.error).toBe('cleanup failed');
    expect(value.results).toEqual([finished]);
    expect(JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')).scenarios).toEqual([finished]);
    expect(goldenSetRun(value, chosen, 1).status).toBe('error');
  } finally {
    release();
    await run;
    rmSync(dir, { recursive: true, force: true });
    vi.resetAllMocks();
  }
});
