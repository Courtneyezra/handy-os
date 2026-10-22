/**
 * Where the spend meter and the trace meet the model calls: the gateway is metered at its one POST,
 * the lane a call is filed under comes from the trace, and a model span carries what the call cost.
 *
 * The case that metered the direct Gemini description went with that route, which is now handed to
 * the layer.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { note, span, TraceCollector, traceLabel, withTrace, type TraceSpan } from '@handy-os/telemetry';
import { gatewayCallShape, GatewayModelClient, gatewayVisionCall } from './gateway';
import { AnthropicModelClient } from './layer';
import { enableSpendMeter, noteModelCall, resetSpendMeterForTests, spendSince } from './spend-meter';
import { tracedAgentClient, tracedDescribe, tracedModelClient } from './traced';

/** What a model span says the call cost. */
const costOf = (s: TraceSpan | undefined): unknown =>
  (s?.metadata as { 'handy.cost_pence'?: unknown } | null | undefined)?.['handy.cost_pence'];

afterEach(() => resetSpendMeterForTests());

/** A fetch that answers one body. Nothing leaves the process. */
const answering =
  (body: unknown): typeof fetch =>
  async () =>
    new Response(JSON.stringify(body), { status: 200 });

describe('the gateway is metered at its one POST', () => {
  it('prices a structured call from the model that served it, net of the cached tokens', async () => {
    enableSpendMeter({ label: () => 'router' });
    const f = answering({
      model: 'anthropic/claude-haiku-4.5-20260101',
      choices: [{ finish_reason: 'stop', message: { content: '{"a":"yes"}' } }],
      usage: { prompt_tokens: 1100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 100 } },
    });
    await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).structured({
      role: 'router',
      model: 'claude-haiku-4-5',
      effort: 'low',
      system: 's',
      user: 'u',
      schema: z.object({ a: z.string() }),
    });
    const r = spendSince()!;
    expect(Object.keys(r.byKind)).toEqual(['router']);
    expect(r.total).toMatchObject({
      calls: 1,
      inputTokens: 1000,
      cacheReadTokens: 100,
      outputTokens: 20,
      unpricedCalls: 0,
    });
    // Haiku: (1000 + 100×0.1 + 20×5)/1e6 = $0.00111 → 0.08658p
    expect(r.total.pence).toBeCloseTo(0.08658, 6);
  });

  it('prices a current-generation call as the model the gateway spells with a dot, never as the older family', async () => {
    enableSpendMeter({ label: () => 'router' });
    const f = answering({
      model: 'anthropic/claude-haiku-5.5',
      choices: [{ finish_reason: 'stop', message: { content: '{"a":"yes"}' } }],
      usage: { prompt_tokens: 1000, completion_tokens: 20 },
    });
    const out = await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).structured({
      role: 'router',
      model: 'claude-haiku-5-5',
      effort: 'low',
      system: 's',
      user: 'u',
      schema: z.object({ a: z.string() }),
    });
    const r = spendSince()!;
    // Haiku 5.5: (1000×0.1 + 20×0.5)/1e6 = $0.00011 → 0.00858p. Read as Haiku 4.5 it was ten times that.
    expect(r.total.pence).toBeCloseTo(0.00858, 6);
    expect(r.total.unpricedCalls).toBe(0);
    expect(out.record.costPence).toBeCloseTo(0.00858, 6);
  });

  it('meters a model the gateway reports that is none of ours as unpriced, never as the one asked for', async () => {
    enableSpendMeter({ label: () => 'router' });
    const f = answering({
      model: 'someone/else-1',
      choices: [{ finish_reason: 'stop', message: { content: '{"a":"yes"}' } }],
      usage: { prompt_tokens: 1000, completion_tokens: 20 },
    });
    await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).structured({
      role: 'router',
      model: 'claude-haiku-5-5',
      effort: 'low',
      system: 's',
      user: 'u',
      schema: z.object({ a: z.string() }),
    });
    expect(spendSince()!.total).toMatchObject({ calls: 1, unpricedCalls: 1 });
  });

  it('meters a 200 carrying an upstream error with the tokens it was billed, before it fails the call', async () => {
    enableSpendMeter({ label: () => 'router' });
    const f = answering({
      model: 'anthropic/claude-haiku-4.5',
      choices: [{ finish_reason: 'error', message: { content: '' } }],
      usage: { prompt_tokens: 1000, completion_tokens: 20 },
    });
    const out = await new GatewayModelClient({ fetch: f, apiKey: 'test-key' }).structured({
      role: 'router',
      model: 'claude-haiku-4-5',
      effort: 'low',
      system: 's',
      user: 'u',
      schema: z.object({ a: z.string() }),
    });
    expect(out.failure).toBe('provider');
    expect(spendSince()!.total).toMatchObject({ calls: 1, inputTokens: 1000, outputTokens: 20 });
  });

  it('meters a direct call whose answer misfits the schema with the tokens it was billed', async () => {
    enableSpendMeter({ label: () => 'router' });
    const client = new AnthropicModelClient();
    Object.assign(client, {
      client: {
        messages: {
          // The SDK's `parse`: the text block parsed with the request's own format, which misfits here.
          parse: async (request: { output_config: { format: { parse: (text: string) => unknown } } }) => ({
            content: [{ type: 'text', text: '{"b":1}' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 1000, output_tokens: 20 },
            parsed_output: request.output_config.format.parse('{"b":1}'),
          }),
        },
      },
    });
    const out = await client.structured({
      role: 'router',
      model: 'claude-haiku-4-5',
      effort: 'low',
      system: 's',
      user: 'u',
      schema: z.object({ a: z.string() }),
    });
    expect(out.output).toBeNull();
    expect(out.failure).toBe('output');
    expect(out.raw).toBe('{"b":1}');
    expect(out.record).toMatchObject({ inputTokens: 1000, outputTokens: 20 });
    expect(spendSince()!.total).toMatchObject({ calls: 1, inputTokens: 1000, outputTokens: 20 });
  });

  it('counts a photo described through the gateway as a media description', async () => {
    enableSpendMeter();
    const f = answering({
      model: 'google/gemini-3.6-flash',
      choices: [{ finish_reason: 'stop', message: { content: '{"summary":"a tap"}' } }],
      usage: { prompt_tokens: 1300, completion_tokens: 200 },
    });
    await gatewayVisionCall(
      {
        bytes: Buffer.from('x'),
        mimeType: 'image/jpeg',
        system: 's',
        userPrompt: 'u',
        model: 'gemini-3.6-flash',
        maxOutputTokens: 100,
        timeoutMs: 1000,
      },
      { fetch: f, apiKey: 'test-key' },
    );
    const r = spendSince()!;
    expect(Object.keys(r.byKind)).toEqual(['media description']);
    expect(r.total.pence).toBeCloseTo(((1300 * 0.75 + 200 * 3.75) / 1e6) * 0.78 * 100, 6);
  });

  it('reads what a request is off the request', () => {
    expect(gatewayCallShape({ tools: [{ type: 'function' }] })).toBe('agent loop');
    expect(gatewayCallShape({ response_format: { type: 'json_schema' } })).toBe('structured');
    expect(gatewayCallShape({ response_format: { type: 'json_object' } })).toBe('media description');
    expect(gatewayCallShape({})).toBe('other');
  });
});

describe('the lane a call is filed under comes from the trace', () => {
  it('is the nearest router, specialist or composer span around the call, and nothing outside one', async () => {
    expect(traceLabel()).toBeNull();
    const seen: Array<string | null> = [];
    await withTrace(new TraceCollector(), () =>
      span('door', 'POST /message', async () => {
        seen.push(traceLabel());
        await span('router', 'router', async () => {
          seen.push(traceLabel());
        });
        await span('specialist', 'quoting', async () => {
          seen.push(traceLabel());
          // A tool and a model call inside the lane are still the lane's.
          await span('tool', 'draft_quote', () =>
            span('model', 'agent claude-sonnet-5', async () => {
              seen.push(traceLabel());
            }),
          );
        });
        await span('composer', 'composer (retry)', async () => {
          seen.push(traceLabel());
        });
        seen.push(traceLabel());
      }),
    );
    expect(seen).toEqual([null, 'router', 'quoting', 'quoting', 'composer (retry)', null]);
    note('hold', 'held');
    expect(traceLabel()).toBeNull();
  });

  it("so the meter files the estimator's loop and its web search under the lane that ran them", async () => {
    enableSpendMeter({ label: traceLabel });
    await withTrace(new TraceCollector(), () =>
      span('specialist', 'quoting', async () => {
        noteModelCall({
          provider: 'anthropic',
          model: 'claude-sonnet-5',
          shape: 'structured',
          usage: { outputTokens: 10 },
        });
        noteModelCall({
          provider: 'anthropic',
          model: 'claude-sonnet-5',
          shape: 'agent loop',
          usage: { outputTokens: 10 },
        });
        noteModelCall({
          provider: 'anthropic',
          model: 'claude-sonnet-5',
          shape: 'web search',
          usage: { outputTokens: 10 },
          webSearchRequests: 2,
        });
      }),
    );
    expect(Object.keys(spendSince()!.byKind).sort()).toEqual([
      'quoting',
      'quoting: agent loop',
      'quoting: web search',
    ]);
  });
});

describe('a model span carries what the call cost', () => {
  it("prices the estimator's loop turn and names its web search apart, the search fee included", async () => {
    const trace = new TraceCollector();
    const loop = {
      messages: {
        create: async (_body: unknown) => ({
          content: [],
          stop_reason: 'tool_use',
          usage: {
            input_tokens: 2,
            output_tokens: 648,
            cache_read_input_tokens: 3002,
            cache_creation_input_tokens: 1054,
          },
        }),
      },
    };
    const search = {
      messages: {
        create: async (_body: unknown) => ({
          content: [{ type: 'text', text: 'about £60' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 60_000, output_tokens: 1_500, server_tool_use: { web_search_requests: 3 } },
        }),
      },
    };
    await withTrace(trace, async () => {
      await tracedAgentClient(loop).messages.create({ model: 'claude-sonnet-5', messages: [] });
      await tracedAgentClient(search, 'web search').messages.create({
        model: 'claude-sonnet-5',
        messages: [],
        tools: [{ type: 'web_search_20260318', name: 'web_search' }],
      });
    });
    const [agent, web] = trace.since();
    expect(agent!.name).toBe('agent claude-sonnet-5');
    expect(costOf(agent)).toBeCloseTo(0.758113, 5);
    expect(web).toMatchObject({
      kind: 'model',
      name: 'web search claude-sonnet-5',
      metadata: { 'gen_ai.usage.input_tokens': 60_000, 'handy.web_search_requests': 3 },
    });
    expect(costOf(web)).toBeCloseTo(12.87, 6);
  });

  it('prices a photo description, and a description served from the cache at nothing', async () => {
    const trace = new TraceCollector();
    const call = {
      path: '/tmp/x.jpg',
      kind: 'image' as const,
      mimeType: 'image/jpeg',
      mediaId: 'm1',
      customerContext: null,
    };
    await withTrace(trace, async () => {
      await tracedDescribe(call, async () => ({
        ok: true,
        description: 'a tap',
        confidence: 'high',
        model: 'gemini-3.6-flash',
        usage: { inputTokens: 1200, outputTokens: 180 },
        durationMs: 900,
        route: 'direct',
      }));
      await tracedDescribe(call, async () => ({
        ok: true,
        description: 'a tap',
        confidence: 'high',
        model: 'gemini-3.6-flash',
        usage: null,
        durationMs: 5,
        cached: true,
      }));
    });
    const [fresh, cached] = trace.since();
    expect(costOf(fresh)).toBeCloseTo(((1200 * 0.75 + 180 * 3.75) / 1e6) * 0.78 * 100, 6);
    expect(costOf(cached)).toBe(0);
  });
});

it.each(['direct', 'gateway'] as const)(
  'prices the one-hour write in %s records, spans and spend metering',
  async (route) => {
    enableSpendMeter();
    const direct = new AnthropicModelClient();
    Object.assign(direct, {
      client: {
        messages: {
          parse: async () => ({
            content: [{ type: 'text', text: '{"ok":true}' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1000 },
            parsed_output: { ok: true },
          }),
        },
      },
    });
    const gateway = new GatewayModelClient({
      apiKey: 'test-key',
      fetch: answering({
        model: 'anthropic/claude-sonnet-5.5',
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 0,
          prompt_tokens_details: { cache_write_tokens: 1000 },
        },
      }),
    });
    const trace = new TraceCollector();
    const result = await withTrace(trace, () =>
      tracedModelClient(route === 'direct' ? direct : gateway).structured({
        role: 'specialist',
        model: 'claude-sonnet-5-5',
        effort: 'medium',
        system: 's',
        user: 'u',
        schema: z.object({ ok: z.boolean() }),
      }),
    );
    expect(result.output).toEqual({ ok: true });
    expect(result.record.costPence).toBeCloseTo(0.312);
    expect(spendSince()!.total).toMatchObject({ calls: 1, cacheWriteTokens: 1000, unpricedCalls: 0 });
    expect(spendSince()!.total.pence).toBeCloseTo(0.312);
    expect(costOf(trace.since()[0])).toBeCloseTo(0.312);
  },
);

it.each(['system', 'tools', 'messages'] as const)(
  'prices agent cache writes using the TTL on %s',
  async (location) => {
    const cache = { type: 'ephemeral', ttl: '1h' };
    const request = {
      model: 'claude-sonnet-5-5',
      ...(location === 'system' ? { system: [{ type: 'text', text: 's', cache_control: cache }] } : {}),
      ...(location === 'tools' ? { tools: [{ name: 'lookup', cache_control: cache }] } : {}),
      ...(location === 'messages'
        ? { messages: [{ role: 'user', content: [{ type: 'text', text: 'u', cache_control: cache }] }] }
        : {}),
    };
    const trace = new TraceCollector();
    await withTrace(trace, () =>
      tracedAgentClient({
        messages: {
          create: async (_body: unknown) => ({
            content: [],
            usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1000 },
          }),
        },
      }).messages.create(request),
    );
    expect(costOf(trace.since()[0])).toBeCloseTo(0.312);
  },
);
