import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  beforeProviderCall,
  emptyRecord,
  enableSpendMeter,
  noteModelCall,
  resetSpendMeterForTests,
  type ModelClient,
} from '@handy-os/agents';
import { z } from 'zod';
import type { SpendGuard } from '@handy-os/evals';
import type * as ConversationRun from '../conversations/run';
import type * as ConversationScenario from '../conversations/scenario';
import { runScenario, tally, type ScenarioResult } from '../conversations/run';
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
    tiers: tally([]),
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

it.each([false, true])('attributes only golden calls, including cleanup rejection: %s', async (reject) => {
  const dir = mkdtempSync(join(tmpdir(), 'golden-spend-'));
  const chosen = [{ id: 'first' }, { id: 'second' }] as Scenario[];
  let sharedSpent = 100;
  enableSpendMeter();
  const inner: ModelClient = {
    structured: async (call) => {
      beforeProviderCall();
      noteModelCall({
        provider: 'gateway',
        model: call.model,
        shape: 'structured',
        usage: { inputTokens: 1000, outputTokens: 10 },
      });
      return {
        output: null,
        record: emptyRecord(call.role, call.model, call.effort ?? null),
        error: null,
        refused: false,
      };
    },
  };
  vi.mocked(loadScenarios).mockReturnValue(chosen);
  vi.mocked(runScenario).mockImplementation(async (scenario, hooks) => {
    await hooks.client.structured({
      role: 'router',
      model: 'claude-haiku-5-5',
      effort: 'low',
      system: 's',
      user: 'u',
      schema: z.object({ answer: z.string() }),
    });
    if (reject && scenario.id === 'first') throw new Error('cleanup failed');
    return {
      id: scenario.id,
      title: scenario.id,
      status: 'passed',
      reason: null,
      paths: [],
      checks: { passed: 0, total: 0 },
      judge: { mean: null, min: null },
      tiers: tally([]),
      spentPence: hooks.spentPence(),
    };
  });
  try {
    const value = await playGolden({
      runId: 'spend',
      guard: {
        get spentPence() {
          return sharedSpent;
        },
        add(pence: number) {
          sharedSpent += pence;
          return { stop: null };
        },
      } as unknown as SpendGuard,
      inner,
      only: chosen.map((s) => s.id),
      concurrency: 2,
      out: dir,
      capPence: 1000,
      open: new Set(),
      log: () => {},
    });
    const calls = JSON.parse(readFileSync(join(dir, 'calls.json'), 'utf8')) as { costPence?: number }[];
    const ownSpend = calls.reduce((sum, call) => sum + (call.costPence ?? 0), 0);
    expect(calls.filter((call) => call.costPence !== undefined)).toHaveLength(2);
    expect(ownSpend).toBeGreaterThan(0);
    expect(value.report.spentPence).toBe(ownSpend);
    expect(value.report.spentPence).toBeCloseTo(sharedSpent - 100);
    expect(JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')).spentPence).toBe(ownSpend);
    expect(goldenSetRun(value, chosen, 1).spentPence).toBe(ownSpend);
    if (reject) expect(value.results).toHaveLength(1);
    else expect(value.results).toHaveLength(2);
  } finally {
    resetSpendMeterForTests();
    vi.resetAllMocks();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Gap D of the batch 4 re-play: golden 03's eight refusals at the postcode turn were in calls.json
// alone, and the report could not say why the turn was held.
it("records the lead's refusals and what was held for Ben on the turn they came on", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'golden-refusals-'));
  const chosen = [{ id: 'held' }] as Scenario[];
  enableSpendMeter();
  const refusal = 'refused: open_question_q1: a reopened field needs evidence after the reopen';
  const inner: ModelClient = {
    structured: async () => {
      throw new Error('not called');
    },
    step: async (call) => {
      beforeProviderCall();
      noteModelCall({
        provider: 'gateway',
        model: call.model,
        shape: 'agent loop',
        usage: { inputTokens: 1000, outputTokens: 10 },
      });
      return {
        toolUses: [],
        output: null,
        text: null,
        record: emptyRecord(call.role, call.model, call.effort ?? null),
        refused: false,
        error: null,
      };
    },
  };
  vi.mocked(loadScenarios).mockReturnValue(chosen);
  vi.mocked(runScenario).mockImplementation(async (scenario, hooks) => {
    const turnOf = async (n: number, refusedTools: string[]) => {
      hooks.refusals?.();
      await hooks.client.step!({
        role: 'lead',
        model: 'claude-sonnet-5-5',
        effort: 'low',
        system: 's',
        messages: [
          {
            role: 'tool_results',
            results: refusedTools.map((content, i) => ({ toolUseId: `toolu_${i}`, content, isError: true })),
          },
        ],
        tools: [],
        final: z.object({}),
      });
      return {
        n,
        replayed: false,
        customer: ['NG3 3EG'],
        action: null,
        replies: [],
        router: [],
        desk: [],
        refused: hooks.refusals?.() ?? [],
        heldDetail: n === 2 ? ['held: reason="the ready draft is uncovered"'] : [],
        judge: null,
        checks: [],
        error: null,
      };
    };
    const turns = [await turnOf(1, []), await turnOf(2, [refusal])];
    return {
      id: scenario.id,
      title: scenario.id,
      status: 'failed',
      reason: null,
      paths: [{ name: 'main', turns, transcript: [], error: null, unplayable: null, setup: [] }],
      checks: { passed: 0, total: 0 },
      judge: { mean: null, min: null },
      tiers: tally(turns),
      spentPence: hooks.spentPence(),
    };
  });
  try {
    const value = await playGolden({
      runId: 'refusals',
      guard: { spentPence: 0, add: () => ({ stop: null }) } as unknown as SpendGuard,
      inner,
      only: ['held'],
      concurrency: 1,
      out: dir,
      capPence: 1000,
      open: new Set(),
      log: () => {},
    });
    const turns = value.results[0]!.paths[0]!.turns;
    expect(turns.map((t) => t.refused)).toEqual([[], [refusal]]);
    const md = readFileSync(join(dir, 'report.md'), 'utf8');
    expect(md).toContain(`Refused:\n- ${refusal}`);
    expect(md).toContain('For Ben:\n- held: reason="the ready draft is uncovered"');
  } finally {
    resetSpendMeterForTests();
    vi.resetAllMocks();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('passes a repeated scenario only when every play passes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'golden-repeat-'));
  const chosen = [{ id: 'flaky' }] as Scenario[];
  const play = (status: ScenarioResult['status']): ScenarioResult => ({
    id: 'flaky',
    title: 'flaky',
    status,
    reason: null,
    paths: [],
    checks: { passed: 0, total: 0 },
    judge: { mean: null, min: null },
    tiers: tally([]),
    spentPence: 0,
  });
  vi.mocked(loadScenarios).mockReturnValue(chosen);
  vi.mocked(runScenario)
    .mockResolvedValueOnce(play('passed'))
    .mockResolvedValueOnce(play('failed'))
    .mockResolvedValueOnce(play('passed'));
  try {
    const value = await playGolden({
      runId: 'repeat',
      guard: { spentPence: 0, add: () => ({ stop: null }) } as unknown as SpendGuard,
      inner: {} as ModelClient,
      only: ['flaky'],
      concurrency: 1,
      out: dir,
      capPence: 100,
      open: new Set(),
      log: () => {},
      repeat: 3,
    });
    expect(runScenario).toHaveBeenCalledTimes(3);
    expect(value.results[0]).toMatchObject({ status: 'failed', repeat: { plays: 3, passed: 2 } });
    expect(value.report.status).toBe('failed');
  } finally {
    vi.resetAllMocks();
    rmSync(dir, { recursive: true, force: true });
  }
});
