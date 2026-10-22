/**
 * One round of the lead agent's tool loop (TECHNICAL-DECISIONS.md 5), in our shape and on the wire.
 *
 * The direct client sends the strict tools as they are, the system prompt and the last tool under the
 * one-hour breakpoint (decision 8), the model free to call a tool or not, and the turn so far in the
 * provider's message shape; what comes back is either the tools the model asked for or its closing
 * answer, parsed. The gateway runs the same round in its own function format, handing the model's
 * reasoning back with the results, and the standby takes a round the gateway could not serve; a text
 * route with no step says so in our shape; and the doubles the tests and the door stand in for the
 * layer script the same rounds. Nothing here reaches a provider: the SDK's `messages.parse` and the
 * gateway's `fetch` are scripted.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TraceCollector, withTrace } from '@handy-os/telemetry';
import { AnthropicModelClient, GatewayFirstClient, modelLayer, NO_TOOL_LOOP } from './layer';
import { DATA_POLICY, GatewayModelClient } from './gateway';
import { FakeModelClient, FaultModelClient, LEAD_MODEL, PROVIDER_REFUSED_ERROR } from './clients';
import { providerToolDefinition } from './provider-tools';
import { tracedModelClient } from './traced';
import type { AgentMessage, AgentStepCall, ModelClient } from './shape';

type StepRequest = {
  model: string;
  max_tokens: number;
  system: unknown;
  tools: Array<Record<string, unknown>>;
  tool_choice: unknown;
  messages: unknown;
  output_config: { format: { type: string; parse: (text: string) => unknown }; effort?: string };
};

type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown };

/** A direct client whose SDK answers with `content`, each text block parsed with the request's own format as the SDK does. */
function answering(content: Block[] | (() => never), stop = 'end_turn') {
  const requests: StepRequest[] = [];
  const direct = new AnthropicModelClient();
  Object.assign(direct, {
    client: {
      messages: {
        parse: async (request: StepRequest) => {
          requests.push(request);
          if (typeof content === 'function') content();
          const blocks = content as Block[];
          let parsed: unknown = null;
          for (const b of blocks) {
            if (b.type !== 'text') continue;
            const one = request.output_config.format.parse(b.text);
            if (parsed === null) parsed = one;
          }
          return {
            stop_reason: stop,
            content: blocks,
            usage: { input_tokens: 21, output_tokens: 9, cache_read_input_tokens: 400 },
            parsed_output: parsed,
          };
        },
      },
    },
  });
  return { direct, requests };
}

const lookup = providerToolDefinition({
  name: 'lookup_case',
  description: 'Read the case file',
  inputSchema: { type: 'object', properties: { caseId: { type: 'string' } }, required: ['caseId'] },
});
const note = providerToolDefinition({
  name: 'write_note',
  description: 'Write a note on the case',
  inputSchema: { type: 'object', properties: { words: { type: 'string' } }, required: ['words'] },
});

const final = z.object({ answer: z.string() });

const messages: AgentMessage[] = [
  { role: 'user', text: 'the turn' },
  {
    role: 'assistant',
    text: 'Reading the case.',
    toolUses: [{ id: 'toolu_1', name: 'lookup_case', input: { caseId: 'c1' } }],
  },
  {
    role: 'tool_results',
    results: [{ toolUseId: 'toolu_1', content: 'the guard refused: not this business', isError: true }],
  },
  { role: 'assistant', text: null, toolUses: [{ id: 'toolu_2', name: 'write_note', input: { words: 'n' } }] },
  { role: 'tool_results', results: [{ toolUseId: 'toolu_2', content: '{"ok":true}', isError: false }] },
];

const stepCall = (
  over: Partial<AgentStepCall<z.infer<typeof final>>> = {},
): AgentStepCall<z.infer<typeof final>> => ({
  role: 'lead',
  model: LEAD_MODEL,
  effort: 'medium',
  system: 'SYSTEM',
  messages,
  tools: [lookup, note],
  final,
  ...over,
});

describe('the direct client runs one round of the tool loop', () => {
  it('asks for the closing answer with no tool choice when the loop says so', async () => {
    const { direct, requests } = answering([{ type: 'text', text: '{"answer":"done"}' }]);
    const res = await direct.step!(stepCall({ toolChoice: 'none' }));
    expect(requests[0]!.tool_choice).toEqual({ type: 'none' });
    expect(res.output).toEqual({ answer: 'done' });
  });

  it('sends the strict tools, the cache breakpoints, a free tool choice and the turn in the provider shape', async () => {
    const { direct, requests } = answering([{ type: 'text', text: '{"answer":"done"}' }]);
    await direct.step!(stepCall());
    const req = requests[0]!;
    expect(req.model).toBe(LEAD_MODEL);
    expect(req.max_tokens).toBe(4000);
    expect(req.system).toEqual([
      { type: 'text', text: 'SYSTEM', cache_control: { type: 'ephemeral', ttl: '1h' } },
    ]);
    expect(req.tools).toEqual([lookup, { ...note, cache_control: { type: 'ephemeral', ttl: '1h' } }]);
    expect(req.tools.every((t) => t.strict === true)).toBe(true);
    expect(req.tool_choice).toEqual({ type: 'auto' });
    expect(req.output_config.format.type).toBe('json_schema');
    expect(req.output_config.effort).toBe('medium');
    expect(req.messages).toEqual([
      { role: 'user', content: 'the turn' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Reading the case.' },
          { type: 'tool_use', id: 'toolu_1', name: 'lookup_case', input: { caseId: 'c1' } },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_1',
            content: 'the guard refused: not this business',
            is_error: true,
          },
        ],
      },
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_2', name: 'write_note', input: { words: 'n' } }],
      },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: '{"ok":true}', is_error: false }],
      },
    ]);
  });

  it('hands back the tools the model asked for, with its words beside them, and no closing answer', async () => {
    const { direct } = answering(
      [
        { type: 'text', text: 'Let me look.' },
        { type: 'tool_use', id: 'toolu_9', name: 'lookup_case', input: { caseId: 'c2' } },
      ],
      'tool_use',
    );
    const out = await direct.step!(stepCall());
    expect(out).toMatchObject({
      toolUses: [{ id: 'toolu_9', name: 'lookup_case', input: { caseId: 'c2' } }],
      output: null,
      text: 'Let me look.',
      refused: false,
      error: null,
    });
    expect(out.failure).toBeUndefined();
    expect(out.record).toMatchObject({
      role: 'lead',
      model: LEAD_MODEL,
      inputTokens: 21,
      outputTokens: 9,
      cacheReadTokens: 400,
      route: 'direct',
    });
  });

  it('parses the closing answer when the model calls no tool', async () => {
    const { direct } = answering([{ type: 'text', text: '{"answer":"booked"}' }]);
    const out = await direct.step!(stepCall());
    expect(out).toMatchObject({ toolUses: [], output: { answer: 'booked' }, refused: false, error: null });
  });

  it('a closing answer that does not fit the schema is an output failure, with the tokens it was billed', async () => {
    const { direct } = answering([{ type: 'text', text: '{"reply":"wrong shape"}' }]);
    const out = await direct.step!(stepCall());
    expect(out.output).toBeNull();
    expect(out.failure).toBe('output');
    expect(out.error).toMatch(/Failed to parse structured output/);
    expect(out.record).toMatchObject({ inputTokens: 21, outputTokens: 9 });
  });

  it('a request the provider never answered is a provider failure, never a throw', async () => {
    const { APIError } = await import('@anthropic-ai/sdk');
    const { direct } = answering(() => {
      throw new APIError(529, undefined, 'overloaded', undefined);
    });
    const out = await direct.step!(stepCall());
    expect(out).toMatchObject({ toolUses: [], output: null, failure: 'provider', error: '529 overloaded' });
    expect(out.record).toMatchObject({ role: 'lead', inputTokens: 0, route: 'direct' });
  });

  it('a refusal is a refusal', async () => {
    const { direct } = answering([], 'refusal');
    const out = await direct.step!(stepCall());
    expect(out).toMatchObject({ refused: true, toolUses: [], output: null });
  });
});

/** A gateway whose `fetch` answers `body` and remembers each request. Nothing leaves the process. */
function gatewayAnswering(body: unknown, status = 200) {
  const sent: Array<Record<string, unknown>> = [];
  const f: typeof fetch = async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(JSON.stringify(body), { status });
  };
  return { gateway: new GatewayModelClient({ fetch: f, apiKey: 'test-key' }), sent };
}

const USAGE = { prompt_tokens: 421, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 400 } };
const REASONING = [
  { type: 'reasoning.text', text: 'look first', signature: 'sig', format: 'anthropic-claude-v1' },
];

describe('the gateway runs one round of the tool loop', () => {
  it('sends the tools, the turn so far, the closing schema and the data policy in its own format', async () => {
    const { gateway, sent } = gatewayAnswering({
      model: 'anthropic/claude-sonnet-5.5',
      choices: [{ finish_reason: 'stop', message: { content: '{"answer":"done"}' } }],
      usage: USAGE,
    });
    const turn: AgentMessage[] = [
      ...messages.slice(0, 1),
      { ...(messages[1] as Extract<AgentMessage, { role: 'assistant' }>), reasoning: REASONING },
      ...messages.slice(2),
    ];
    await gateway.step(stepCall({ messages: turn }));
    const body = sent[0]!;
    expect(body).toMatchObject({
      model: 'anthropic/claude-sonnet-5.5',
      provider: DATA_POLICY,
      reasoning: { effort: 'medium' },
      tool_choice: 'auto',
      response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true } },
    });
    // No fallback list: the lead agent's words reach the customer, so no other model writes them (answer 199).
    expect(body).not.toHaveProperty('models');
    const tools = body.tools as Array<Record<string, unknown>>;
    expect(tools.map((t) => (t.function as { name: string }).name)).toEqual(['lookup_case', 'write_note']);
    expect(tools[0]).not.toHaveProperty('cache_control');
    expect(tools[1]).toMatchObject({ cache_control: { type: 'ephemeral', ttl: '1h' } });
    expect(body.messages).toEqual([
      {
        role: 'system',
        content: [{ type: 'text', text: 'SYSTEM', cache_control: { type: 'ephemeral', ttl: '1h' } }],
      },
      { role: 'user', content: 'the turn' },
      {
        role: 'assistant',
        content: 'Reading the case.',
        tool_calls: [
          {
            id: 'toolu_1',
            type: 'function',
            function: { name: 'lookup_case', arguments: '{"caseId":"c1"}' },
          },
        ],
        reasoning_details: REASONING,
      },
      { role: 'tool', tool_call_id: 'toolu_1', content: 'the guard refused: not this business' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'toolu_2', type: 'function', function: { name: 'write_note', arguments: '{"words":"n"}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'toolu_2', content: '{"ok":true}' },
    ]);
  });

  it('asks for the closing answer with no tool choice when the loop says so', async () => {
    const { gateway, sent } = gatewayAnswering({
      choices: [{ finish_reason: 'stop', message: { content: '{"answer":"done"}' } }],
    });
    await gateway.step(stepCall({ toolChoice: 'none' }));
    expect(sent[0]!.tool_choice).toBe('none');
  });

  it('hands back the tools the model asked for with its reasoning, and the loop carries that reasoning on', async () => {
    const { gateway } = gatewayAnswering({
      model: 'anthropic/claude-sonnet-5.5-20261001',
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            content: 'Checking.',
            tool_calls: [
              {
                id: 'toolu_9',
                type: 'function',
                function: { name: 'lookup_case', arguments: '{"caseId":"c2"}' },
              },
            ],
            reasoning_details: REASONING,
          },
        },
      ],
      usage: USAGE,
    });
    const out = await gateway.step(stepCall());
    expect(out).toMatchObject({
      toolUses: [{ id: 'toolu_9', name: 'lookup_case', input: { caseId: 'c2' } }],
      output: null,
      text: 'Checking.',
      reasoning: REASONING,
      error: null,
      refused: false,
    });
    expect(out.record).toMatchObject({
      role: 'lead',
      model: LEAD_MODEL,
      route: 'gateway',
      reportedModel: 'anthropic/claude-sonnet-5.5-20261001',
      inputTokens: 21,
      cacheReadTokens: 400,
    });
    // Priced as Sonnet 5.5, the model the gateway served: 21 in at $2, 400 cached at $0.20, 9 out at $10.
    expect(out.record.costPence).toBeCloseTo(((21 * 2 + 400 * 0.2 + 9 * 10) / 1e6) * 0.78 * 100, 10);
  });

  it('parses the closing answer against the closing schema, and reads a misfit as an unusable answer', async () => {
    const done = await gatewayAnswering({
      choices: [{ finish_reason: 'stop', message: { content: '{"answer":"done"}' } }],
    }).gateway.step(stepCall());
    expect(done).toMatchObject({ toolUses: [], output: { answer: 'done' }, error: null });
    const misfit = await gatewayAnswering({
      choices: [{ finish_reason: 'stop', message: { content: '{"reply":"x"}' } }],
    }).gateway.step(stepCall());
    expect(misfit).toMatchObject({ toolUses: [], output: null, failure: 'output' });
    expect(misfit.error).toMatch(/does not fit the schema/);
  });

  it('reads a tool call it cannot parse as an unusable answer, never as a call to run', async () => {
    const out = await gatewayAnswering({
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            tool_calls: [
              { id: 'toolu_3', type: 'function', function: { name: 'lookup_case', arguments: '{"caseId":' } },
            ],
          },
        },
      ],
    }).gateway.step(stepCall());
    expect(out).toMatchObject({ toolUses: [], output: null, failure: 'output' });
  });

  it('a refusal is a refusal, a policy refusal too, and an outage is a provider failure', async () => {
    const filtered = await gatewayAnswering({
      choices: [{ finish_reason: 'content_filter', message: { content: null } }],
    }).gateway.step(stepCall());
    expect(filtered).toMatchObject({ refused: true, toolUses: [] });
    const policy = await gatewayAnswering(
      { error: { message: 'No endpoints found matching your data policy' } },
      404,
    ).gateway.step(stepCall());
    expect(policy).toMatchObject({ refused: true, toolUses: [], output: null });
    expect(policy.failure).toBeUndefined();
    const down = await gatewayAnswering({ error: { message: 'overloaded' } }, 503).gateway.step(stepCall());
    expect(down).toMatchObject({ refused: false, failure: 'provider', toolUses: [] });
    expect(down.record).toMatchObject({ role: 'lead', route: 'gateway', inputTokens: 0 });
  });
});

describe('who serves a step', () => {
  it('the gateway serves a step, and the standby is never asked', async () => {
    const { gateway } = gatewayAnswering({
      choices: [{ finish_reason: 'stop', message: { content: '{"answer":"from the gateway"}' } }],
    });
    const standby = new FakeModelClient({ lead: () => ({ final: { answer: 'from the standby' } }) });
    const out = await new GatewayFirstClient({ gateway, standby }).step(stepCall());
    expect(out.output).toEqual({ answer: 'from the gateway' });
    expect(standby.calls).toEqual([]);
  });

  it('a round the gateway cannot serve goes to the direct standby, and with none configured fails as the gateway failed', async () => {
    const { gateway } = gatewayAnswering({ error: { message: 'overloaded' } }, 503);
    const standby = new FakeModelClient({ lead: () => ({ final: { answer: 'from the standby' } }) });
    const out = await new GatewayFirstClient({ gateway, standby }).step(stepCall());
    expect(out.output).toEqual({ answer: 'from the standby' });
    expect(standby.calls).toHaveLength(1);
    const alone = await new GatewayFirstClient({ gateway, env: {} }).step(stepCall());
    expect(alone).toMatchObject({ output: null, failure: 'provider', record: { route: 'gateway' } });
  });

  it('a text route with no tool loop says so in our shape', async () => {
    const text: ModelClient = {
      structured: async () => ({ output: null, record: null!, refused: false, error: 'x' }),
    };
    const out = await modelLayer({ text }, {}).step!(stepCall());
    expect(out).toMatchObject({ toolUses: [], output: null, error: NO_TOOL_LOOP, failure: 'provider' });
    expect(NO_TOOL_LOOP).toBe('the text route cannot run a tool loop');
    expect(out.record).toMatchObject({ role: 'lead', model: LEAD_MODEL, costPence: null });
  });

  it('the layer traces a step with the tools it asked for by name', async () => {
    const trace = new TraceCollector();
    const fake = new FakeModelClient({
      lead: () => ({ tools: [{ name: 'lookup_case', input: { caseId: 'c1' } }] }),
    });
    await withTrace(trace, () => modelLayer({ text: fake }, {}).step!(stepCall()));
    const [span] = trace.since();
    expect(span).toMatchObject({ kind: 'model', name: `chat ${LEAD_MODEL}` });
    expect(span!.metadata).toMatchObject({
      'gen_ai.operation.name': 'chat',
      'gen_ai.request.model': LEAD_MODEL,
      'gen_ai.usage.input_tokens': 100,
      'handy.role': 'lead',
      'handy.tool_uses': ['lookup_case'],
    });
    expect(tracedModelClient(fake).step).toBeTypeOf('function');
    expect(tracedModelClient({ structured: fake.structured.bind(fake) }).step).toBeUndefined();
  });
});

describe('the doubles script the rounds', () => {
  it('the fake asks for tools, then gives its closing answer, and records each round', async () => {
    const seen: Array<AgentMessage[] | undefined> = [];
    const fake = new FakeModelClient({
      lead: ({ n, messages: m }) => {
        seen.push(m);
        return n === 1
          ? {
              tools: [
                { name: 'lookup_case', input: { caseId: 'c1' } },
                { name: 'write_note', input: { words: 'n' }, id: 'mine' },
              ],
            }
          : { final: { answer: 'done' } };
      },
    });
    const first = await fake.step(stepCall({ messages: [{ role: 'user', text: 'hello' }] }));
    expect(first.toolUses).toEqual([
      { id: 'toolu_fake_1_0', name: 'lookup_case', input: { caseId: 'c1' } },
      { id: 'mine', name: 'write_note', input: { words: 'n' } },
    ]);
    expect(first.output).toBeNull();
    const second = await fake.step(stepCall());
    expect(second).toMatchObject({ toolUses: [], output: { answer: 'done' }, error: null });
    expect(second.record).toMatchObject({ role: 'lead', inputTokens: 100, outputTokens: 50 });
    expect(fake.calls.map((c) => c.role)).toEqual(['lead', 'lead']);
    expect(fake.calls[0]).toMatchObject({
      model: LEAD_MODEL,
      effort: 'medium',
      system: 'SYSTEM',
      user: JSON.stringify({ role: 'user', text: 'hello' }),
      tools: [lookup, note],
    });
    expect(seen[1]).toBe(messages);
  });

  it('the fake fails a closing answer that misfits, a declined round and a missing handler as a real round would', async () => {
    const misfit = await new FakeModelClient({ lead: () => ({ final: { reply: 'x' } }) }).step(stepCall());
    expect(misfit).toMatchObject({ output: null, failure: 'output' });
    expect(misfit.error).toMatch(/does not fit the schema/);
    expect((await new FakeModelClient({ lead: () => ({ refused: true }) }).step(stepCall())).refused).toBe(
      true,
    );
    expect(await new FakeModelClient({ lead: () => ({ error: '529' }) }).step(stepCall())).toMatchObject({
      error: '529',
      failure: 'provider',
    });
    expect(await new FakeModelClient({}).step(stepCall())).toMatchObject({
      error: 'no fake handler for lead',
      failure: 'provider',
    });
  });

  it("the door's provider fault refuses the round, the turn-wide fault fails it, and otherwise the inner client serves it", async () => {
    const inner = new FakeModelClient({ lead: () => ({ final: { answer: 'through' } }) });
    expect(await new FaultModelClient(inner, () => 'provider').step(stepCall())).toMatchObject({
      output: null,
      error: PROVIDER_REFUSED_ERROR,
      failure: 'provider',
    });
    expect((await new FaultModelClient(inner, () => 'router_and_fallback').step(stepCall())).error).toMatch(
      /fault switch made the lead call fail/,
    );
    expect(inner.calls).toEqual([]);
    expect((await new FaultModelClient(inner, () => 'router').step(stepCall())).output).toEqual({
      answer: 'through',
    });
    const bare: ModelClient = { structured: inner.structured.bind(inner) };
    expect((await new FaultModelClient(bare, () => 'off').step(stepCall())).error).toBe(NO_TOOL_LOOP);
  });
});
