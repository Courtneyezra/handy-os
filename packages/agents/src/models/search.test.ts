/**
 * The lead agent's web search through the gateway: the web plugin on its native engine under the
 * data policy, the answer's citations as its pages, and the search fee on its record and the spend
 * meter. With an injected fetch, so nothing leaves the process and no key is read.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { DATA_POLICY, GatewayModelClient, gatewayCallShape } from './gateway';
import { GatewayFirstClient, modelLayer, NO_SEARCH } from './layer';
import { enableSpendMeter, resetSpendMeterForTests, spendSince } from './spend-meter';
import { SEARCH_SYSTEM, withSearchFee, type ModelClient, type SearchCall } from './shape';

const call: SearchCall = {
  role: 'lead',
  model: 'claude-haiku-5-5',
  query: 'Brimley 2 door wardrobe assembly time',
  maxSearches: 1,
  context: { caseId: 'case-1', turnId: 'turn-1', runId: 'run-1' },
};

function answering(body: unknown) {
  const seen: Record<string, unknown>[] = [];
  const f: typeof fetch = async (_url, init) => {
    seen.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(JSON.stringify(body), { status: 200 });
  };
  return { f, seen };
}

const ANSWER = {
  model: 'anthropic/claude-haiku-5.5',
  usage: { prompt_tokens: 4000, completion_tokens: 120 },
  choices: [
    {
      finish_reason: 'stop',
      message: {
        content: 'It is a two-person build of about three hours.',
        annotations: [
          {
            type: 'url_citation',
            url_citation: { url: 'https://reviews.example.invalid/a', title: 'Review A' },
          },
          {
            type: 'url_citation',
            url_citation: { url: 'https://reviews.example.invalid/a', title: 'Review A' },
          },
          { type: 'url_citation', url_citation: { url: 'javascript:alert(1)', title: 'not a page' } },
        ],
      },
    },
  ],
};

afterEach(() => resetSpendMeterForTests());

describe('a web search through the gateway', () => {
  it('asks for the web plugin on its native engine, under the data policy, with the query alone', async () => {
    const { f, seen } = answering(ANSWER);
    const out = await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).search(call);
    expect(seen[0]).toMatchObject({
      model: 'anthropic/claude-haiku-5.5',
      provider: DATA_POLICY,
      plugins: [{ id: 'web', engine: 'native', max_results: 3 }],
      messages: [
        { role: 'system', content: SEARCH_SYSTEM },
        { role: 'user', content: call.query },
      ],
    });
    expect(gatewayCallShape(seen[0])).toBe('web search');
    expect(out).toMatchObject({
      answer: 'It is a two-person build of about three hours.',
      sources: [{ title: 'Review A', url: 'https://reviews.example.invalid/a' }],
      searches: 1,
      error: null,
    });
    expect(out.record).toMatchObject({ role: 'lead', route: 'gateway', caseId: 'case-1' });
  });

  it('meters the search fee beside the tokens, at least one search for a web-plugin call', async () => {
    enableSpendMeter();
    const { f } = answering(ANSWER);
    const out = await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).search(call);
    const reading = spendSince(0)!;
    expect(reading.total.webSearches).toBe(1);
    expect(reading.byKind['web search']?.calls).toBe(1);
    // Haiku 5.5's tokens are a fraction of a penny; the search fee is $10 a thousand, 0.78p.
    expect(reading.total.pence).toBeGreaterThan(0.78);
    expect(out.record.costPence).toBeCloseTo(reading.total.pence, 6);
  });

  it('counts what the usage reports when it reports more', async () => {
    enableSpendMeter();
    const { f } = answering({
      ...ANSWER,
      usage: { ...ANSWER.usage, server_tool_use: { web_search_requests: 2 } },
    });
    const out = await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).search(call);
    expect(out.searches).toBe(2);
    expect(spendSince(0)!.total.webSearches).toBe(2);
  });

  it('says so when no answer came back, and when the route cannot search', async () => {
    const { f } = answering({ ...ANSWER, choices: [{ finish_reason: 'stop', message: { content: '' } }] });
    const out = await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).search(call);
    expect(out).toMatchObject({ answer: null, error: 'no answer came back', failure: 'output' });
    const text: ModelClient = { structured: async () => ({}) as never };
    expect(await modelLayer({ text }).search(call)).toMatchObject({ answer: null, error: NO_SEARCH });
  });

  it('falls back to the standby when the gateway cannot be reached', async () => {
    const down: typeof fetch = async () => {
      throw new Error('connect ECONNREFUSED');
    };
    const standby: ModelClient = {
      structured: async () => ({}) as never,
      search: async (c) => ({
        answer: 'From the standby.',
        sources: [],
        searches: 1,
        record: withSearchFee(
          {
            role: c.role,
            model: c.model,
            effort: null,
            inputTokens: 1,
            outputTokens: 1,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costPence: 0,
            durationMs: 1,
          },
          1,
        ),
        error: null,
      }),
    };
    const out = await new GatewayFirstClient({
      gateway: new GatewayModelClient({ fetch: down, apiKey: 'test-key' }),
      standby,
    }).search(call);
    expect(out.answer).toBe('From the standby.');
    expect(out.record.costPence).toBeCloseTo(0.78, 6);
  });
});
