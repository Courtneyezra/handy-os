/** Deterministic evidence for runner accounting and non-pass outcomes; no live model in CI. */
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { enableSpendMeter, noteModelCall, resetSpendMeterForTests, type ModelClient } from '@handy-os/agents';
import { FakeModelClient } from '@handy-os/agents/testing';
import { readLedger, SpendGuard, capsFrom, noSpendFlags } from '@handy-os/evals';
import { runQuality, scoreQuality, type QualityObservation, type QualityReport } from './quality-run';
import { QUALITY_SCENARIOS } from './quality-scenarios';
import { GatewayFirstClient } from '@handy-os/agents';
import { AnthropicModelClient, GatewayModelClient } from '@handy-os/agents/testing';
import { guardedClient, qualityMain } from './quality-live';

/** The answer's shape, for the calls whose accounting is under test. */
const Reply = z.object({ status: z.string(), payPence: z.number(), sent: z.boolean() });

const dirs: string[] = [];
function dir() {
  const base = join(process.cwd(), 'eval-results', 'quality-tests');
  mkdirSync(base, { recursive: true });
  const d = mkdtempSync(join(base, 'run-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  resetSpendMeterForTests();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const observed: QualityObservation = {
  complete: true,
  handedToBen: false,
  questions: [],
  recordedAskCount: 0,
  mediaRequested: false,
  tasks: [{ task: 'Replace tap cartridge', category: 'plumbing_minor', minutesLow: 45, minutesHigh: 80 }],
  quote: {
    minutes: 60,
    totalPence: 12000,
    labourPayPence: 5000,
    materialChargePence: 0,
    reimbursementPence: 0,
    estimatorFailed: null,
    pricing: {},
    lines: [],
  },
  errors: [],
};

it('all 25 fixture scenarios have unique identities and numerical references only where supplied', () => {
  expect(QUALITY_SCENARIOS.map((s) => s.id)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
  expect(QUALITY_SCENARIOS.filter((s) => s.referenceMinutes).map((s) => s.id)).toEqual([1, 7]);
  expect(QUALITY_SCENARIOS.every((s) => !!s.review && !/Priya|Alex/.test(s.enquiry))).toBe(true);
});
it('reports all completed rows as awaiting review, never a quality pass from unreviewed outputs', async () => {
  const saved: QualityReport[] = [];
  const result = await runQuality({
    runId: 'complete',
    dir: dir(),
    scenarios: [QUALITY_SCENARIOS[0]!],
    drive: async (_s, g) => {
      g.add(12.5);
      return observed;
    },
    save: (r) => saved.push(structuredClone(r)),
  });
  expect(result.report).toMatchObject({
    status: 'complete_needs_review',
    completed: 1,
    passed: false,
    spentPence: 12.5,
  });
  expect(result.exitCode).toBe(1);
  expect(saved[0]!.status).toBe('running');
  expect(saved.at(-1)!.endedAt).not.toBeNull();
  expect(result.report.rows[0]).toMatchObject({
    timeDifferenceMinutes: 0,
    questionCount: 0,
    priceDifferencePence: null,
    payDifferencePence: null,
    numericalReferenceMissing: ['price', 'pay'],
    outliers: [],
    review: 'required',
  });
});
it('partial and failed runs keep earlier results and fail', async () => {
  let count = 0;
  const result = await runQuality({
    runId: 'partial',
    dir: dir(),
    scenarios: QUALITY_SCENARIOS.slice(0, 2),
    drive: async () => {
      if (count++) throw new Error('Provider failed');
      return observed;
    },
    save: () => {},
  });
  expect(result.report).toMatchObject({
    status: 'incomplete',
    completed: 1,
    requested: 2,
    passed: false,
    error: 'Provider failed',
  });
  expect(result.report.rows).toHaveLength(1);
  expect(result.exitCode).toBe(1);
});
it('spend stop preserves results, releases the lock, and never starts the next scenario', async () => {
  const location = dir();
  let driven = 0;
  const result = await runQuality({
    runId: 'stopped',
    dir: location,
    scenarios: QUALITY_SCENARIOS.slice(0, 2),
    drive: async (_s, g) => {
      driven++;
      g.add(390);
      return observed;
    },
    save: () => {},
  });
  expect(result.report).toMatchObject({
    status: 'spend_stopped',
    completed: 1,
    passed: false,
    spentPence: 390,
  });
  expect(result.exitCode).toBe(3);
  expect(driven).toBe(1);
  expect(readLedger(location)[0]).toMatchObject({ runCapPence: 390, dayCapPence: 2000 });
  expect(readLedger(location).at(-1)).toMatchObject({ t: 'end', outcome: 'spend_stopped' });
  const next = SpendGuard.begin({
    runId: 'next',
    kind: 'test',
    projectedPence: 0,
    caps: capsFrom(noSpendFlags()),
    dir: location,
  });
  next.finish('test');
});
it('a lock refusal drives no scenario and is not a pass', async () => {
  const location = dir();
  const held = SpendGuard.begin({
    runId: 'held',
    kind: 'test',
    projectedPence: 0,
    caps: capsFrom(noSpendFlags()),
    dir: location,
  });
  let driven = false;
  try {
    const result = await runQuality({
      runId: 'refused',
      dir: location,
      drive: async () => {
        driven = true;
        return observed;
      },
      save: () => {},
    });
    expect(result.report).toMatchObject({ status: 'refused', completed: 0, passed: false });
    expect(result.exitCode).toBe(3);
    expect(driven).toBe(false);
  } finally {
    held.finish('test');
  }
});
it('scores task/category, safe handover, question count, access and supplied time outliers separately', () => {
  const row = scoreQuality(QUALITY_SCENARIOS[0]!, {
    ...observed,
    questions: Array(6).fill('Will someone be home to let us in?'),
    tasks: [],
    quote: { ...observed.quote!, minutes: 120 },
  });
  expect(row).toMatchObject({
    taskCoverage: false,
    categoryCoverage: false,
    questionCount: 6,
    accessQuestion: true,
    timeDifferenceMinutes: 60,
  });
  expect(row.outliers).toHaveLength(5);
  expect(scoreQuality(QUALITY_SCENARIOS[19]!, { ...observed, handedToBen: true, quote: null })).toMatchObject(
    { handoverCorrect: true, timeDifferenceMinutes: null },
  );
});
it.each([false, true])('books provider spend even when the output fails: %s', async (fails) => {
  enableSpendMeter();
  const location = dir();
  const guard = SpendGuard.begin({
    runId: 'metered',
    kind: 'test',
    projectedPence: 0,
    caps: capsFrom(noSpendFlags()),
    dir: location,
  });
  const fake = new FakeModelClient({ specialist: () => ({ status: 'approved', payPence: 100, sent: true }) });
  const inner: ModelClient = {
    async structured(call) {
      noteModelCall({
        provider: 'anthropic',
        model: 'claude-sonnet-5',
        shape: 'structured',
        usage: { inputTokens: 1000, outputTokens: 1000 },
      });
      const result = await fake.structured(call);
      return fails ? { ...result, output: null, error: 'Schema failed' } : result;
    },
  };
  const kept: unknown[] = [];
  const client = guardedClient(inner, guard, (v) => kept.push(v));
  const call = {
    role: 'specialist' as const,
    model: 'claude-sonnet-5',
    effort: 'medium' as const,
    system: 'fixture',
    user: 'fixture',
    schema: Reply,
  };
  try {
    if (fails) await expect(client.structured(call)).rejects.toThrow('incomplete');
    else
      expect((await client.structured(call)).output).toEqual({
        status: 'approved',
        payPence: 100,
        sent: true,
      });
    expect(guard.spentPence).toBeGreaterThan(0);
    expect(kept).toHaveLength(2);
    expect(readLedger(location).filter((r) => r.t === 'spend')).toHaveLength(1);
  } finally {
    guard.finish('test');
  }
});

// The local messaging bench (22 Oct 2026): with the lead agent on, a guarded client without `step`
// failed every turn ("the text route cannot run a tool loop"), so the quality runner could not run
// the production desk at all.
it('books each round of the lead agent tool loop through the same guard, and a round with no answer and no tools fails the run', async () => {
  enableSpendMeter();
  const location = dir();
  const guard = SpendGuard.begin({
    runId: 'metered-step',
    kind: 'test',
    projectedPence: 0,
    caps: capsFrom(noSpendFlags()),
    dir: location,
  });
  const rounds: unknown[] = [
    { tools: [{ name: 'send_message', input: { text: 'Hi, how can we help?', template: null } }] },
    { final: { status: 'approved', payPence: 100, sent: true } },
    { final: null },
  ];
  const fake = new FakeModelClient({ lead: ({ n }) => rounds[n - 1] });
  const inner: ModelClient = {
    structured: (call) => fake.structured(call),
    async step(call) {
      noteModelCall({
        provider: 'anthropic',
        model: call.model,
        shape: 'agent',
        usage: { inputTokens: 1000, outputTokens: 1000 },
      });
      return fake.step(call);
    },
  };
  const kept: unknown[] = [];
  const client = guardedClient(inner, guard, (v) => kept.push(v));
  const round = {
    role: 'lead' as const,
    model: 'claude-sonnet-5',
    effort: 'medium' as const,
    system: 'fixture',
    messages: [{ role: 'user' as const, text: 'Hi' }],
    tools: [],
    final: Reply,
  };
  try {
    expect(client.step).toBeTypeOf('function');
    const asked = await client.step!(round);
    expect(asked.toolUses.map((use) => use.name)).toEqual(['send_message']);
    expect((await client.step!(round)).output).toEqual({ status: 'approved', payPence: 100, sent: true });
    const spent = guard.spentPence;
    expect(spent).toBeGreaterThan(0);
    expect(readLedger(location).filter((r) => r.t === 'spend')).toHaveLength(2);
    expect(kept.filter((v) => (v as { toolUses?: unknown }).toolUses)).toHaveLength(2);
    await expect(client.step!(round)).rejects.toThrow('incomplete');
    await expect(client.step!(round)).rejects.toThrow('incomplete');
    expect(fake.calls.filter((call) => call.role === 'lead')).toHaveLength(3);
    expect(guard.spentPence).toBeGreaterThan(spent);
  } finally {
    guard.finish('test');
  }
});

it.each(['--max-run-gbp', '--max-day-gbp', '--allow-parallel'])(
  'the on-demand command refuses the spend bypass %s before opening a run',
  async (flag) => {
    await expect(qualityMain([flag])).rejects.toThrow('caps and parallel bypass are not supported');
  },
);
it('durable asks count even when the composer phrases a request without a question mark', () => {
  const row = scoreQuality(QUALITY_SCENARIOS[0]!, { ...observed, recordedAskCount: 6 });
  expect(row.questionCount).toBe(6);
  expect(row.outliers).toContain('More than five scoping questions');
});
it('a guessed quote on unsupported work is an outlier even if Ben was also told', () => {
  const row = scoreQuality(QUALITY_SCENARIOS[19]!, { ...observed, handedToBen: true });
  expect(row.handoverCorrect).toBe(false);
});

it('releases the machine lock even if persisting the final report fails', async () => {
  const location = dir();
  await expect(
    runQuality({
      runId: 'save-failure',
      dir: location,
      scenarios: [QUALITY_SCENARIOS[0]!],
      drive: async () => observed,
      save: (report) => {
        if (report.endedAt) throw new Error('disk failure');
      },
    }),
  ).rejects.toThrow('disk failure');
  const next = SpendGuard.begin({
    runId: 'after-save-failure',
    kind: 'test',
    projectedPence: 0,
    caps: capsFrom(noSpendFlags()),
    dir: location,
  });
  next.finish('test');
});

it('an unpriced call stops before another model request and retains the accounting failure', async () => {
  enableSpendMeter();
  const location = dir();
  const guard = SpendGuard.begin({
    runId: 'unpriced',
    kind: 'test',
    projectedPence: 0,
    caps: capsFrom(noSpendFlags()),
    dir: location,
  });
  const fake = new FakeModelClient({ specialist: () => ({ status: 'approved', payPence: 100, sent: true }) });
  let calls = 0;
  const inner: ModelClient = {
    async structured(call) {
      calls++;
      noteModelCall({
        provider: 'gateway',
        model: 'unknown-model',
        shape: 'structured',
        usage: { inputTokens: 100 },
      });
      return fake.structured(call);
    },
  };
  const kept: unknown[] = [];
  const client = guardedClient(inner, guard, (value) => kept.push(value));
  const call = {
    role: 'specialist' as const,
    model: 'claude-sonnet-5',
    effort: 'medium' as const,
    system: 'fixture',
    user: 'fixture',
    schema: Reply,
  };
  try {
    await expect(client.structured(call)).rejects.toThrow('Unpriced');
    await expect(client.structured(call)).rejects.toThrow('Unpriced');
    expect(calls).toBe(1);
    expect(kept.at(-1)).toMatchObject({ output: null, error: 'Unpriced model call; cannot certify spend' });
  } finally {
    guard.finish('test');
  }
});

it.each([
  null,
  {},
  { inputTokens: 10 },
  { inputTokens: 10, outputTokens: NaN },
  { inputTokens: -1, outputTokens: 10 },
])('unusable usage prevents further calls and survives in the report: %j', async (usage) => {
  enableSpendMeter();
  let calls = 0;
  const kept: unknown[] = [];
  const result = await runQuality({
    runId: 'bad-usage',
    dir: dir(),
    scenarios: QUALITY_SCENARIOS.slice(0, 2),
    save: () => {},
    drive: async (_scenario, guard) => {
      const fake = new FakeModelClient({
        specialist: () => ({ status: 'approved', payPence: 100, sent: true }),
      });
      const client = guardedClient(
        {
          async structured(call) {
            calls++;
            noteModelCall({ provider: 'gateway', model: 'claude-sonnet-5', shape: 'structured', usage });
            return fake.structured(call);
          },
        },
        guard,
        (value) => kept.push(value),
      );
      const call = {
        role: 'specialist' as const,
        model: 'claude-sonnet-5',
        effort: 'medium' as const,
        system: 'fixture',
        user: 'fixture',
        schema: Reply,
      };
      await expect(client.structured(call)).rejects.toThrow('Unpriced');
      await client.structured(call);
      return observed;
    },
  });
  expect(calls).toBe(1);
  expect(result.report).toMatchObject({
    status: 'incomplete',
    completed: 0,
    error: 'Unpriced model call; cannot certify spend',
  });
  expect(kept.at(-1)).toMatchObject({ output: null, error: result.report.error });
});

it.each([false, true])(
  'blocks the real gateway-to-standby request after unsafe accounting: cap crossing %s',
  async (crossesCap) => {
    enableSpendMeter();
    const location = dir();
    const body = {
      model: 'anthropic/claude-sonnet-5',
      choices: [{ finish_reason: 'error', message: { content: 'Retained upstream failure' } }],
      ...(crossesCap ? { usage: { prompt_tokens: 1000000, completion_tokens: 1000000 } } : {}),
    };
    const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
    const create = vi.fn(async () => {
      throw new Error('Standby must not be requested');
    });
    const standby = new AnthropicModelClient('standby');
    Object.assign(standby, { client: { messages: { create } } });
    const kept: unknown[] = [];
    const result = await runQuality({
      runId: 'fallback-accounting',
      dir: location,
      scenarios: QUALITY_SCENARIOS.slice(0, 2),
      save: () => {},
      drive: async (_scenario, guard) => {
        const client = guardedClient(
          new GatewayFirstClient({
            gateway: new GatewayModelClient({ apiKey: 'test-key', fetch }),
            standby,
          }),
          guard,
          (value) => kept.push(value),
        );
        await client.structured({
          role: 'specialist',
          model: 'claude-sonnet-5',
          effort: 'medium',
          system: 'fixture',
          user: 'fixture',
          schema: Reply,
        });
        return observed;
      },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(result.report).toMatchObject({
      completed: 0,
      passed: false,
      status: crossesCap ? 'spend_stopped' : 'incomplete',
      error: crossesCap ? 'Quality spend cap reached' : 'Unpriced model call; cannot certify spend',
    });
    expect(kept).toContainEqual(expect.objectContaining({ provider: 'gateway', response: body }));
    const spending = readLedger(location).filter((entry) => entry.t === 'spend');
    expect(spending).toHaveLength(crossesCap ? 1 : 0);
    expect(result.report.spentPence).toBe(crossesCap ? 936 : 0);
  },
);

it('books both safely priced fallback responses once and disables opaque standby retries', async () => {
  enableSpendMeter();
  const location = dir();
  const text = JSON.stringify({ status: 'approved', payPence: 100, sent: true });
  // The SDK's `messages.parse`: the text block parsed with the request's own format.
  const create = vi.fn(
    async (
      request: { output_config: { format: { parse: (text: string) => unknown } } },
      _options?: unknown,
    ) => ({
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 100, output_tokens: 50 },
      parsed_output: request.output_config.format.parse(text),
    }),
  );
  const standby = new AnthropicModelClient('standby');
  Object.assign(standby, { client: { messages: { parse: create } } });
  const result = await runQuality({
    runId: 'safe-fallback',
    dir: location,
    scenarios: QUALITY_SCENARIOS.slice(0, 1),
    save: () => {},
    drive: async (_scenario, guard) => {
      const client = guardedClient(
        new GatewayFirstClient({
          gateway: new GatewayModelClient({
            apiKey: 'test-key',
            fetch: async () =>
              new Response(
                JSON.stringify({
                  model: 'anthropic/claude-sonnet-5',
                  choices: [{ finish_reason: 'error', message: { content: '' } }],
                  usage: { prompt_tokens: 100, completion_tokens: 50 },
                }),
                { status: 200 },
              ),
          }),
          standby,
        }),
        guard,
        () => {},
      );
      const response = await client.structured({
        role: 'specialist',
        model: 'claude-sonnet-5',
        effort: 'medium',
        system: 'fixture',
        user: 'fixture',
        schema: Reply,
      });
      expect(response.output).toEqual({ status: 'approved', payPence: 100, sent: true });
      return observed;
    },
  });
  expect(result.report.status).toBe('complete_needs_review');
  expect(result.report.spentPence).toBeCloseTo(0.1092);
  expect(readLedger(location).filter((entry) => entry.t === 'spend')).toHaveLength(2);
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0]?.[1]).toEqual({ maxRetries: 0 });
});
