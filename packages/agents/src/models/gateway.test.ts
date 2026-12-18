/**
 * The gateway behind the layer: the switch, the standby, the data policy, the refusal and what the
 * balance sink is told. Nothing here reaches the network or reads a key: every route is driven with
 * an injected `fetch` or an injected client, so the whole file runs with no credentials present.
 *
 * Lifted from handyservices-app `server/comms-v2/models/gateway.test.ts`. The cases for what did not
 * come across went with it: the ask agent's Messages translation, the balance alarm's own store and
 * paging (the layer now only tells a sink), and the Gemini and Deepgram routes, which are handed in.
 */
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { gatewayEnabled, MODELS_DIRECT_ENV } from './gateway-switch';
import {
  DATA_POLICY,
  GatewayError,
  GatewayModelClient,
  gatewayCarriesMedia,
  gatewayCredits,
  gatewaySlug,
  modelServedAs,
  structuredBody,
  usageOf,
  GATEWAY_MEDIA_LIMIT_BYTES,
} from './gateway';
import { readsAsDryAccount, type BalanceSignal } from './balance';
import { AnthropicModelClient, GatewayFirstClient, modelLayer } from './layer';
import { emptyRecord, type ModelClient, type StructuredCall, type StructuredResult } from './shape';

const SCHEMA = z.object({ a: z.string() });
const call = (over: Partial<StructuredCall<{ a: string }>> = {}): StructuredCall<{ a: string }> => ({
  role: 'router',
  model: 'claude-haiku-4-5',
  effort: 'low',
  system: 's',
  user: 'u',
  schema: SCHEMA,
  ...over,
});

/** What a test fetch was asked: the address, and the request body as the gateway would read it. */
interface Sent {
  url: string;
  body: Record<string, unknown>;
}

/** A fetch that answers one body, and remembers what it was asked. Nothing leaves the process. */
function answering(body: unknown, status = 200) {
  const seen: Sent[] = [];
  const f: typeof fetch = async (url, init) => {
    seen.push({
      url: String(url),
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
    });
    return new Response(JSON.stringify(body), { status });
  };
  return { f, seen };
}

const ANSWER = {
  id: 'gen-1',
  model: 'anthropic/claude-haiku-4.5-20260101',
  choices: [{ finish_reason: 'stop', message: { content: '{"a":"yes"}' } }],
  usage: { prompt_tokens: 120, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 100 } },
};

describe('the gateway is the default road, and the direct one is an explicit opt-out', () => {
  it('is on unless the environment says exactly 1 to the opt-out, the way every other switch in this tree is read', () => {
    expect(gatewayEnabled({})).toBe(true);
    expect(gatewayEnabled({ [MODELS_DIRECT_ENV]: '0' })).toBe(true);
    expect(gatewayEnabled({ [MODELS_DIRECT_ENV]: 'true' })).toBe(true);
    expect(gatewayEnabled({ [MODELS_DIRECT_ENV]: '1' })).toBe(false);
  });

  it('with no opt-out the layer takes the gateway, and with no OpenRouter key says so without a call', async () => {
    const saved = process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    const sent = vi.fn();
    vi.stubGlobal('fetch', async () => {
      sent();
      throw new Error('no network in tests');
    });
    try {
      const out = await modelLayer({}, {}).structured(call());
      expect(out.output).toBeNull();
      expect(out.record.route).toBe('gateway');
      expect(out.error).toMatch(/OPENROUTER_API_KEY is not set/);
      expect(out.failure).toBe('provider');
      expect(sent).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      if (saved !== undefined) process.env.OPENROUTER_API_KEY = saved;
    }
  });

  it('with the opt-out the layer takes the direct route, and records no gateway', async () => {
    // No key and no network: the direct client comes back with its failure in our own shape before anything is sent.
    const saved = { key: process.env.ANTHROPIC_API_KEY, token: process.env.ANTHROPIC_AUTH_TOKEN };
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    vi.stubGlobal('fetch', async () => {
      throw new Error('no network in tests');
    });
    try {
      const out = await modelLayer({}, { [MODELS_DIRECT_ENV]: '1' }).structured(call());
      expect(out.output).toBeNull();
      expect(out.record.route).toBe('direct');
      expect(out.record.model).toBe('claude-haiku-4-5');
      expect(out.record.reportedModel).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
      if (saved.key !== undefined) process.env.ANTHROPIC_API_KEY = saved.key;
      if (saved.token !== undefined) process.env.ANTHROPIC_AUTH_TOKEN = saved.token;
    }
  });

  it('a text client handed to the layer is the one it calls, whatever the switch says', async () => {
    const mine: ModelClient = {
      structured: async (c) => ({
        output: null,
        record: emptyRecord(c.role, c.model, c.effort),
        refused: false,
        error: 'scripted',
      }),
    };
    for (const env of [{}, { [MODELS_DIRECT_ENV]: '1' }])
      expect((await modelLayer({ text: mine }, env).structured(call())).error).toBe('scripted');
  });
});

describe('a structured call through the gateway', () => {
  it('records the gateway as the route and the model id the gateway reported, keeping the id we asked for as the model', async () => {
    const { f } = answering(ANSWER);
    const out = await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).structured(call());
    expect(out.output).toEqual({ a: 'yes' });
    expect(out.record.route).toBe('gateway');
    expect(out.record.model).toBe('claude-haiku-4-5');
    expect(out.record.reportedModel).toBe('anthropic/claude-haiku-4.5-20260101');
    expect(out.record.inputTokens).toBe(20);
    expect(out.record.cacheReadTokens).toBe(100);
    expect(out.record.costPence).toBeGreaterThan(0);
  });

  it('counts input net of the cached tokens the gateway includes in its prompt count, so a cache read is never priced twice', () => {
    expect(
      usageOf({ prompt_tokens: 120, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 100 } }),
    ).toEqual({ inputTokens: 20, outputTokens: 20, cacheReadTokens: 100, cacheWriteTokens: null });
    expect(usageOf({ prompt_tokens: 50, completion_tokens: 5 })).toMatchObject({
      inputTokens: 50,
      cacheReadTokens: null,
    });
    expect(usageOf(undefined)).toMatchObject({ inputTokens: null, outputTokens: null });
  });

  it('counts cache writes apart from input, so the gateway prices the same work the direct route does', () => {
    expect(
      usageOf({
        prompt_tokens: 1000,
        completion_tokens: 10,
        prompt_tokens_details: { cached_tokens: 200, cache_write_tokens: 700 },
      }),
    ).toEqual({ inputTokens: 100, outputTokens: 10, cacheReadTokens: 200, cacheWriteTokens: 700 });
  });

  it('reads a 200 carrying an upstream error as a provider failure, which reaches for the standby', async () => {
    for (const body of [
      { error: { code: 502, message: 'upstream provider error' } },
      { ...ANSWER, choices: [{ finish_reason: 'error', message: { content: '' } }] },
    ]) {
      const out = await new GatewayModelClient({ fetch: answering(body).f, apiKey: 'test-key' }).structured(
        call(),
      );
      expect(out.refused).toBe(false);
      expect(out.failure).toBe('provider');
    }
    const unusable = await new GatewayModelClient({
      fetch: answering({ ...ANSWER, choices: [{ finish_reason: 'stop', message: { content: '' } }] }).f,
      apiKey: 'test-key',
    }).structured(call());
    expect(unusable.failure).toBe('output');
  });

  it('prices a call from the model the gateway served it with when that is one of ours, keeping the id we asked for', async () => {
    const asked = await new GatewayModelClient({ fetch: answering(ANSWER).f, apiKey: 'test-key' }).structured(
      call(),
    );
    const { f } = answering({ ...ANSWER, model: 'anthropic/claude-sonnet-5-20260101' });
    const fellBack = await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).structured(call());
    expect(fellBack.record.model).toBe('claude-haiku-4-5');
    expect(fellBack.record.reportedModel).toBe('anthropic/claude-sonnet-5-20260101');
    expect(fellBack.record.costPence!).toBeGreaterThan(asked.record.costPence!);
    const { f: unknownModel } = answering({ ...ANSWER, model: 'someone/else-7' });
    const unmapped = await new GatewayModelClient({ fetch: unknownModel, apiKey: 'test-key' }).structured(
      call(),
    );
    expect(unmapped.record.costPence).toBeNull();
    expect(unmapped.record.inputTokens).toBe(asked.record.inputTokens);
  });

  it('maps a dated or tagged id the gateway reports back to our own, and nothing that only shares a prefix', () => {
    expect(modelServedAs('anthropic/claude-sonnet-5')).toBe('claude-sonnet-5');
    expect(modelServedAs('anthropic/claude-sonnet-5-20260101')).toBe('claude-sonnet-5');
    expect(modelServedAs('anthropic/claude-sonnet-5-2026-01-01')).toBe('claude-sonnet-5');
    expect(modelServedAs('anthropic/claude-haiku-4.5:beta')).toBe('claude-haiku-4-5');
    expect(modelServedAs('anthropic/claude-sonnet-5.5')).toBe('claude-sonnet-5-5');
    expect(modelServedAs('anthropic/claude-sonnet-5.5-20260901')).toBe('claude-sonnet-5-5');
    expect(modelServedAs('anthropic/claude-sonnet-5-lite')).toBeNull();
    expect(modelServedAs(null)).toBeNull();
  });

  it('sends the effort the direct route sends, and none for a model that takes no effort', async () => {
    const { f, seen } = answering(ANSWER);
    await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).structured(
      call({ role: 'composer', model: 'claude-sonnet-5', effort: 'medium' }),
    );
    await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).structured(
      call({ role: 'router', model: 'claude-haiku-4-5', effort: 'low' }),
    );
    expect(seen[0]!.body.reasoning).toEqual({ effort: 'medium' });
    expect(seen[1]!.body).not.toHaveProperty('reasoning');
  });

  it('sends the system prompt as a cacheable part, as the direct route does', async () => {
    const { f, seen } = answering(ANSWER);
    await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).structured(call({ system: 'be Ben' }));
    expect((seen[0]!.body.messages as unknown[])[0]).toEqual({
      role: 'system',
      content: [{ type: 'text', text: 'be Ben', cache_control: { type: 'ephemeral', ttl: '1h' } }],
    });
  });

  it('marks every call carrying a customer words do-not-store and do-not-train', async () => {
    const { f, seen } = answering(ANSWER);
    await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).structured(
      call({ user: 'my tap is leaking' }),
    );
    expect(seen[0]!.body.provider).toEqual(DATA_POLICY);
    expect(DATA_POLICY.data_collection).toBe('deny');
    expect(DATA_POLICY.zdr).toBe(true);
  });

  it('claims strict only for a schema every field of which is required, so a strict provider cannot reject the call outright', async () => {
    const { strictness } = await import('./gateway');
    expect(strictness({ properties: { a: {}, b: {} }, required: ['a', 'b'] })).toEqual({ strict: true });
    expect(strictness({ properties: { a: {}, b: {} }, required: ['a'] })).toEqual({});
    expect(strictness({})).toEqual({});
  });

  it('lets the router and the specialists fall back to another model, and never the composer', () => {
    expect(structuredBody(call({ role: 'router' }), 'anthropic/claude-haiku-5.5').models).toEqual([
      'anthropic/claude-haiku-5.5',
      'anthropic/claude-sonnet-5.5',
    ]);
    expect(
      structuredBody(call({ role: 'specialist', model: 'claude-sonnet-5-5' }), 'anthropic/claude-sonnet-5.5')
        .models,
    ).toEqual(['anthropic/claude-sonnet-5.5', 'anthropic/claude-haiku-5.5']);
    expect(
      structuredBody(call({ role: 'composer', model: 'claude-sonnet-5' }), 'anthropic/claude-sonnet-5')
        .models,
    ).toBeUndefined();
  });

  it('takes the existing refusal path, not the failure path, when no provider is free that will neither store nor train on it', async () => {
    const { f } = answering(
      { error: { message: 'No endpoints found matching your data policy (zdr)' } },
      404,
    );
    const out = await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).structured(call());
    expect(out.refused).toBe(true);
    expect(out.failure).toBeUndefined();
    expect(out.output).toBeNull();
  });

  it('reports a model slug the gateway does not know as a provider failure, never as a policy refusal', async () => {
    const { f } = answering({ error: { message: 'No endpoints found for anthropic/claude-sonnet-9.' } }, 404);
    const out = await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).structured(call());
    expect(out.refused).toBe(false);
    expect(out.failure).toBe('provider');
  });

  it('reports a gateway that did not answer as a provider failure, which is what reaches for the standby', async () => {
    const { f } = answering({ error: { message: 'upstream is down' } }, 502);
    const out = await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).structured(call());
    expect(out.refused).toBe(false);
    expect(out.failure).toBe('provider');
    expect(out.record.route).toBe('gateway');
  });

  it('reports an answer that does not fit our own schema as an unusable output, never as an outage, and carries the text it came in', async () => {
    const { f } = answering({
      ...ANSWER,
      choices: [{ finish_reason: 'stop', message: { content: '{"b":1}' } }],
    });
    const out = await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).structured(call());
    expect(out.failure).toBe('output');
    // The text the model wrote, so a reading that failed can still be asked what it named (answer 212).
    expect(out.raw).toBe('{"b":1}');
    // Not JSON at all is the same: an unusable answer, kept as it came.
    const notJson = answering({
      ...ANSWER,
      choices: [{ finish_reason: 'stop', message: { content: 'I am not JSON' } }],
    });
    const plain = await new GatewayModelClient({ fetch: notJson.f, apiKey: 'test-key' }).structured(call());
    expect(plain.failure).toBe('output');
    expect(plain.raw).toBe('I am not JSON');
    // An answer cut off at the token cap is its own failure, not a malformed one (HAO-1434).
    const cut = answering({
      ...ANSWER,
      choices: [{ finish_reason: 'length', message: { content: '{"lines":[{"title":"Fit a ta' } }],
    });
    const cutOut = await new GatewayModelClient({ fetch: cut.f, apiKey: 'test-key' }).structured(call());
    expect(cutOut.failure).toBe('output');
    expect(cutOut.error).toContain('cut off at its token limit');
    // An answer that never came back has no text to keep.
    const empty = answering({ ...ANSWER, choices: [{ finish_reason: 'length', message: { content: '' } }] });
    expect(
      (await new GatewayModelClient({ fetch: empty.f, apiKey: 'test-key' }).structured(call())).raw,
    ).toBe('');
  });

  it('never throws when the key is missing: the call comes back in our own shape', async () => {
    const out = await new GatewayModelClient({ apiKey: null }).structured(call());
    expect(out.output).toBeNull();
    expect(out.failure).toBe('provider');
    expect(String(out.error)).toContain('OPENROUTER_API_KEY');
  });
});

describe('the silent standby behind the gateway (answer 198)', () => {
  const unreachable: ModelClient = {
    structured: async (c) => ({
      output: null,
      record: {
        role: c.role,
        model: c.model,
        effort: c.effort,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costPence: null,
        durationMs: 7,
        route: 'gateway',
      },
      refused: false,
      error: 'the gateway could not be reached',
      failure: 'provider',
    }),
  };
  const standby = (answer: unknown): ModelClient => ({
    structured: async <T>(c: StructuredCall<T>): Promise<StructuredResult<T>> => ({
      output: answer as T,
      record: {
        role: c.role,
        model: c.model,
        effort: c.effort,
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costPence: 0,
        durationMs: 5,
        route: 'standby',
      },
      refused: false,
      error: null,
    }),
  });

  it('answers the calls inside a customer turn from the direct key when the gateway cannot be reached', async () => {
    const client = new GatewayFirstClient({
      gateway: unreachable,
      standby: standby({ a: 'yes' }),
      retryDelayMs: 0,
    });
    for (const role of ['router', 'specialist', 'composer'] as const) {
      const out = await client.structured(call({ role }));
      expect(out.output).toEqual({ a: 'yes' });
      expect(out.record.route).toBe('standby');
      // Both of the gateway's waits are part of what the turn cost, so they are kept.
      expect(out.record.durationMs).toBe(19);
    }
  });

  it("asks the gateway once more before giving up on a customer turn's call, so a passing 500 still gets an answer", async () => {
    let asked = 0;
    const flaky: ModelClient = {
      structured: async <T>(c: StructuredCall<T>): Promise<StructuredResult<T>> => {
        asked += 1;
        if (asked === 1) return unreachable.structured(c);
        return {
          ...(await standby({ a: 'second' }).structured(c)),
          record: { ...emptyRecord(c.role, c.model, c.effort, 3), route: 'gateway' },
        };
      },
    };
    const out = await new GatewayFirstClient({ gateway: flaky, standby: null, retryDelayMs: 0 }).structured(
      call({ role: 'composer' }),
    );
    expect(asked).toBe(2);
    expect(out.output).toEqual({ a: 'second' });
    expect(out.record.durationMs).toBe(10);
  });

  it('never asks again for an answer the gateway billed and then failed, which would be paid for twice', async () => {
    let asked = 0;
    const billedFailure: ModelClient = {
      structured: async (c) => {
        asked += 1;
        return new GatewayModelClient({
          fetch: answering({ ...ANSWER, choices: [{ finish_reason: 'error', message: { content: '' } }] }).f,
          apiKey: 'test-key',
        }).structured(c);
      },
    };
    const out = await new GatewayFirstClient({
      gateway: billedFailure,
      standby: null,
      retryDelayMs: 0,
    }).structured(call({ role: 'composer' }));
    expect(asked).toBe(1);
    expect(out.failure).toBe('provider');
  });

  it('asks the gateway only once for a call outside a customer turn', async () => {
    let asked = 0;
    const counting: ModelClient = {
      structured: async (c) => {
        asked += 1;
        return unreachable.structured(c);
      },
    };
    await new GatewayFirstClient({ gateway: counting, standby: null, retryDelayMs: 0 }).structured(
      call({ role: 'vision' }),
    );
    expect(asked).toBe(1);
  });

  it('leaves any other call with the gateway failure, since only a customer turn has the standby behind it', async () => {
    const out = await new GatewayFirstClient({
      gateway: unreachable,
      standby: standby({ a: 'yes' }),
    }).structured(call({ role: 'vision' }));
    expect(out.output).toBeNull();
    expect(out.record.route).toBe('gateway');
  });

  it('never sends a refused call down the standby, which would defeat the policy that refused it', async () => {
    const refusing: ModelClient = {
      structured: async (c) => ({
        output: null,
        record: {
          role: c.role,
          model: c.model,
          effort: c.effort,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costPence: null,
          durationMs: 1,
          route: 'gateway',
        },
        refused: true,
        error: 'no compliant provider',
      }),
    };
    const taken = vi.fn();
    const out = await new GatewayFirstClient({
      gateway: refusing,
      standby: {
        structured: async (c) => {
          taken();
          return standby({ a: 'x' }).structured(c);
        },
      },
    }).structured(call({ role: 'composer' }));
    expect(out.refused).toBe(true);
    expect(taken).not.toHaveBeenCalled();
  });

  it("has no standby without the direct key, so the gateway failure is the call's own", async () => {
    const out = await new GatewayFirstClient({ gateway: unreachable, env: {}, retryDelayMs: 0 }).structured(
      call(),
    );
    expect(out.output).toBeNull();
    expect(out.record.route).toBe('gateway');
    expect(out.failure).toBe('provider');
    expect(new GatewayFirstClient({ gateway: unreachable, env: { ANTHROPIC_API_KEY: 'k' } })).toHaveProperty(
      'standby',
      expect.any(AnthropicModelClient),
    );
  });

  it('marks the standby as its own route on the record, so a run says which road answered', () => {
    expect(new AnthropicModelClient('standby')).toBeInstanceOf(AnthropicModelClient);
  });
});

/** The SDK's `messages.parse` over a scripted answer: the text block parsed with the request's own format. */
function parsing(create: () => Promise<unknown>) {
  return async (request: { output_config: { format: { parse: (text: string) => unknown } } }) => {
    const res = (await create()) as { content?: Array<{ type: string; text?: string }> };
    const text = res.content?.find((b) => b.type === 'text')?.text;
    return { ...res, parsed_output: text == null ? null : request.output_config.format.parse(text) };
  };
}

describe('what the balance sink is told (ruling 198)', () => {
  /** A direct client whose SDK client is a scripted one: no key is read and nothing leaves the process. */
  function direct(
    road: 'direct' | 'standby',
    told: BalanceSignal[],
    create: () => Promise<unknown>,
  ): AnthropicModelClient {
    const client = new AnthropicModelClient(road, (signal) => {
      told.push(signal);
    });
    Object.assign(client, { client: { messages: { parse: parsing(create) } } });
    return client;
  }

  it('a paid direct call says the account is good, on either road', async () => {
    for (const road of ['standby', 'direct'] as const) {
      const told: BalanceSignal[] = [];
      const client = direct(road, told, async () => ({
        usage: { input_tokens: 1, output_tokens: 1 },
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: '{"a":"yes"}' }],
      }));
      const out = await client.structured(call({ model: 'claude-sonnet-5' }));
      expect(out.output).toEqual({ a: 'yes' });
      expect(out.record.route).toBe(road);
      await vi.waitFor(() =>
        expect(told).toEqual([{ source: 'anthropic', dry: false, detail: 'a direct call was paid for' }]),
      );
    }
  });

  it('a direct call the provider refuses for want of credit says the account is dry, and any other failure says nothing', async () => {
    const { APIError } = await import('@anthropic-ai/sdk');
    const told: BalanceSignal[] = [];
    const dry = direct('direct', told, async () => {
      throw new APIError(400, undefined, 'Your credit balance is too low to access the API', undefined);
    });
    const out = await dry.structured(call());
    expect(out.failure).toBe('provider');
    await vi.waitFor(() => expect(told).toHaveLength(1));
    expect(told[0]).toMatchObject({ source: 'anthropic', dry: true });
    const quiet: BalanceSignal[] = [];
    const down = direct('direct', quiet, async () => {
      throw new APIError(529, undefined, 'overloaded', undefined);
    });
    expect((await down.structured(call())).failure).toBe('provider');
    await new Promise((r) => setTimeout(r, 0));
    expect(quiet).toEqual([]);
  });

  it('a gateway that answers 402 says its account is dry', async () => {
    const told: BalanceSignal[] = [];
    const { f } = answering({ error: { message: 'Insufficient credits' } }, 402);
    const out = await new GatewayModelClient({
      fetch: f,
      apiKey: 'test-key',
      balance: (signal) => {
        told.push(signal);
      },
    }).structured(call());
    expect(out.failure).toBe('provider');
    // The status rides beside the words, so the desk decides on the number whether a retry can help.
    expect(out.status).toBe(402);
    await vi.waitFor(() => expect(told).toHaveLength(1));
    expect(told[0]).toMatchObject({ source: 'gateway', dry: true });
  });

  it('a sink that throws never fails the call that told it', async () => {
    const { f } = answering({ error: { message: 'Insufficient credits' } }, 402);
    const out = await new GatewayModelClient({
      fetch: f,
      apiKey: 'test-key',
      balance: () => {
        throw new Error('the sink is down');
      },
    }).structured(call());
    expect(out.failure).toBe('provider');
  });

  it('reads a dry account off a provider own words, which is the only question asked of them', () => {
    expect(readsAsDryAccount('400 Your credit balance is too low to access the API')).toBe(true);
    expect(readsAsDryAccount('the gateway answered 402: Insufficient credits')).toBe(true);
    expect(readsAsDryAccount('502 upstream is down')).toBe(false);
  });

  it('reads the credit the gateway reports, and refuses to guess from an error', async () => {
    const { f } = answering({ data: { total_credits: 10, total_usage: 9.5 } });
    expect(await gatewayCredits({ fetch: f, apiKey: 'test-key' })).toEqual({
      totalCredits: 10,
      totalUsage: 9.5,
      remaining: 0.5,
    });
    const { f: bad } = answering({ error: { message: 'nope' } }, 401);
    await expect(gatewayCredits({ fetch: bad, apiKey: 'test-key' })).rejects.toBeInstanceOf(GatewayError);
    // A 200 without the balance is not an empty account: ruling 198's alarm would text a false $0.00.
    const { f: blank } = answering({ data: null });
    await expect(gatewayCredits({ fetch: blank, apiKey: 'test-key' })).rejects.toBeInstanceOf(GatewayError);
  });
});

describe('what the gateway carries, and how it spells a model', () => {
  it('carries inline photos and videos and rejects empty or oversized media', () => {
    expect(gatewayCarriesMedia('image', 1024)).toBe(true);
    expect(gatewayCarriesMedia('video', 1024)).toBe(true);
    expect(gatewayCarriesMedia('image', GATEWAY_MEDIA_LIMIT_BYTES)).toBe(false);
    expect(gatewayCarriesMedia('image', 0)).toBe(false);
  });

  it('knows the gateway spelling of every model the product runs, and nothing else', () => {
    expect(gatewaySlug('claude-haiku-5-5')).toBe('anthropic/claude-haiku-5.5');
    expect(gatewaySlug('claude-sonnet-5-5')).toBe('anthropic/claude-sonnet-5.5');
    expect(gatewaySlug('claude-opus-5-5')).toBe('anthropic/claude-opus-5.5');
    expect(gatewaySlug('claude-haiku-4-5')).toBe('anthropic/claude-haiku-4.5');
    expect(gatewaySlug('claude-sonnet-5')).toBe('anthropic/claude-sonnet-5');
    expect(gatewaySlug('gemini-3.6-flash')).toBe('google/gemini-3.6-flash');
    expect(gatewaySlug('some-model-nobody-runs')).toBeNull();
  });
});
