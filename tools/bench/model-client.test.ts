import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  beforeProviderCall,
  emptyRecord,
  enableSpendMeter,
  GatewayModelClient,
  noteModelCall,
  resetSpendMeterForTests,
  spendSince,
  type ModelClient,
  type SearchCall,
  type SearchResult,
} from '@handy-os/agents';
import { TraceCollector, withTrace } from '@handy-os/telemetry';
import { benchClient } from './model-client';

const call: SearchCall = {
  role: 'lead',
  model: 'claude-haiku-5-5',
  query: 'Example wardrobe assembly time',
  maxSearches: 1,
  context: { caseId: 'case-1', turnId: 'turn-1', runId: 'run-1' },
};
const answer = {
  model: 'anthropic/claude-haiku-5.5',
  usage: { prompt_tokens: 4000, completion_tokens: 120 },
  choices: [
    {
      finish_reason: 'stop',
      message: {
        content: 'Assembly takes three hours.',
        annotations: [
          {
            type: 'url_citation',
            url_citation: { title: 'Assembly guide', url: 'https://example.invalid/guide' },
          },
        ],
      },
    },
  ],
};
function setup(cap = Infinity) {
  let spent = 0;
  const spend = {
    add: vi.fn((pence: number) => {
      spent += pence;
      return { spentPence: spent, dayPence: spent, stop: spent >= cap ? 'cap reached' : null };
    }),
  };
  const accounting = { failure: null as string | null };
  const records: unknown[] = [];
  const trace = new TraceCollector(Infinity);
  return {
    spend,
    accounting,
    records,
    trace,
    wrap: (inner: ModelClient) => benchClient(inner, spend, (r) => records.push(r), accounting),
  };
}
beforeEach(() => enableSpendMeter());
afterEach(() => resetSpendMeterForTests());

it('forwards search inputs and results with sources and one provider charge', async () => {
  const env = setup();
  const fetcher = vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 }));
  const inner = new GatewayModelClient({ fetch: fetcher, apiKey: 'test-key' });
  const search = vi.spyOn(inner, 'search');
  const client = env.wrap(inner);
  const result = await withTrace(env.trace, () => client.search!(call));
  expect(search).toHaveBeenCalledExactlyOnceWith(call);
  expect(result).toBe(await search.mock.results[0]!.value);
  expect(result.sources).toEqual([{ title: 'Assembly guide', url: 'https://example.invalid/guide' }]);
  expect(spendSince()!.total.calls).toBe(1);
  expect(env.spend.add.mock.calls.filter(([pence]) => pence > 0)).toHaveLength(1);
  expect(env.spend.add(0).spentPence).toBeCloseTo(spendSince()!.total.pence);
  expect(env.records).toContainEqual(
    expect.objectContaining({
      input: call,
      output: { answer: result.answer, sources: result.sources, searches: result.searches },
      record: result.record,
    }),
  );
  expect(env.trace.since()[0]).toMatchObject({
    input: { query: call.query, maxSearches: 1 },
    output: { answer: result.answer, sources: result.sources },
    error: null,
  });
  expect(env.trace.since()[0]!.metadata).toMatchObject({
    'gen_ai.request.model': call.model,
    'handy.web_search_requests': result.searches,
  });
});

it('preserves a failed search result and its measured attempt', async () => {
  const env = setup();
  const inner = new GatewayModelClient({
    fetch: async () => new Response(JSON.stringify({ ...answer, choices: [] }), { status: 200 }),
    apiKey: 'test-key',
  });
  const search = vi.spyOn(inner, 'search');
  const result = await withTrace(env.trace, () => env.wrap(inner).search!(call));
  expect(result).toBe(await search.mock.results[0]!.value);
  expect(result.error).toBe('no answer came back');
  expect(env.trace.since()[0]?.error).toBe(result.error);
  expect(env.spend.add(0).spentPence).toBeCloseTo(spendSince()!.total.pence);
  expect(env.records).toContainEqual(
    expect.objectContaining({ input: call, error: result.error, record: result.record }),
  );
});

it('preserves thrown errors and records the attempted search without charging twice', async () => {
  const env = setup();
  const failure = new Error('transport failed');
  const search = vi.fn(async () => {
    beforeProviderCall();
    throw failure;
  });
  const client = env.wrap({ structured: vi.fn(), search });
  await expect(withTrace(env.trace, () => client.search!(call))).rejects.toBe(failure);
  expect(env.records).toContainEqual(
    expect.objectContaining({ input: call, error: 'Error: transport failed' }),
  );
  expect(env.trace.since()[0]?.error).toContain('transport failed');
  expect(env.accounting.failure).toBe('Unpriced model call');
  await expect(client.search!(call)).rejects.toThrow('Unpriced model call');
  expect(search).toHaveBeenCalledTimes(1);
  expect(env.spend.add.mock.calls.every(([pence]) => pence === 0)).toBe(true);
});

it.each([0, 0.001])('stops provider attempts at the spend cap %s', async (cap) => {
  const env = setup(cap);
  const result: SearchResult = {
    answer: 'Found it',
    sources: [],
    searches: 1,
    record: emptyRecord('lead', call.model, null),
    error: null,
  };
  const search = vi.fn(async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      beforeProviderCall();
      noteModelCall({
        provider: 'anthropic',
        model: call.model,
        shape: 'web search',
        usage: { inputTokens: 1000, outputTokens: 10 },
        webSearchRequests: 1,
      });
    }
    return result;
  });
  const client = env.wrap({ structured: vi.fn(), search });
  await expect(withTrace(env.trace, () => client.search!(call))).rejects.toThrow('Bench spend cap reached');
  expect(spendSince()!.total.calls).toBe(cap === 0 ? 0 : 1);
  expect(search).toHaveBeenCalledTimes(cap === 0 ? 0 : 1);
  expect(env.trace.since()[0]?.error).toContain('Bench spend cap reached');
  expect(env.spend.add(0).spentPence).toBe(spendSince()!.total.pence);
});

it('accounts for each provider attempt once when search falls back', async () => {
  const env = setup();
  const result: SearchResult = {
    answer: 'Found it',
    sources: [],
    searches: 1,
    record: emptyRecord('lead', call.model, null),
    error: null,
  };
  const search = vi.fn(async () => {
    for (const provider of ['gateway', 'anthropic'] as const) {
      beforeProviderCall();
      noteModelCall({
        provider,
        model: call.model,
        shape: 'web search',
        usage: { inputTokens: 1000, outputTokens: 10 },
        webSearchRequests: 1,
      });
    }
    return result;
  });
  expect(await env.wrap({ structured: vi.fn(), search }).search!(call)).toBe(result);
  expect(spendSince()!.total.calls).toBe(2);
  expect(env.spend.add.mock.calls.filter(([pence]) => pence > 0)).toHaveLength(2);
  expect(env.spend.add(0).spentPence).toBe(spendSince()!.total.pence);
});

it('preserves absent optional methods and forwards structured and step calls', async () => {
  const env = setup();
  const structured = vi.fn(async () => ({ output: 'structured', error: null }));
  const step = vi.fn(async () => ({ output: 'step', toolUses: [], text: '', refused: false, error: null }));
  const without = env.wrap({ structured } as unknown as ModelClient);
  expect(without.search).toBeUndefined();
  expect(without.step).toBeUndefined();
  const client = env.wrap({ structured, step } as unknown as ModelClient);
  const request = { role: 'lead', model: call.model };
  expect(await client.structured(request as never)).toEqual({ output: 'structured', error: null });
  expect(await client.step!(request as never)).toMatchObject({ output: 'step' });
  expect(structured).toHaveBeenCalledExactlyOnceWith(request);
  expect(step).toHaveBeenCalledExactlyOnceWith(request);
});
