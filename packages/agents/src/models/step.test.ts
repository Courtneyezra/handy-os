/**
 * One round of the lead agent's tool loop (TECHNICAL-DECISIONS.md 5), in our shape and on the wire.
 *
 * The direct client sends the strict tools as they are, the system prompt and the last tool under the
 * one-hour breakpoint (decision 8), the model free to call a tool or not, and the turn so far in the
 * provider's message shape; what comes back is either the tools the model asked for or its closing
 * answer, parsed. The gateway carries no tool loop, so a step goes to the standby; a text route with
 * no step says so in our shape; and the doubles the tests and the door stand in for the layer script
 * the same rounds. Nothing here reaches a provider: the SDK's `messages.parse` is scripted.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TraceCollector, withTrace } from '@handy-os/telemetry';
import { AnthropicModelClient, GatewayFirstClient, modelLayer, NO_TOOL_LOOP } from './layer';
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

describe('who serves a step', () => {
  it('the gateway carries no tool loop, so a step goes to the direct standby', async () => {
    const gatewayCalls: unknown[] = [];
    const gateway: ModelClient = {
      structured: async (call) => {
        gatewayCalls.push(call);
        throw new Error('the gateway was asked');
      },
    };
    const standby = new FakeModelClient({ lead: () => ({ final: { answer: 'from the standby' } }) });
    const out = await new GatewayFirstClient({ gateway, standby }).step(stepCall());
    expect(out.output).toEqual({ answer: 'from the standby' });
    expect(gatewayCalls).toEqual([]);
    expect(standby.calls).toHaveLength(1);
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
