/**
 * Every model output goes to a provider as the SDK's own rendering of its zod schema, through
 * `messages.parse` (TECHNICAL-DECISIONS.md, 7): a plain object with `additionalProperties: false` on
 * every object in it, the system prompt under a one-hour cache breakpoint (decision 8), and an
 * answer that does not fit the schema kept with the tokens it was billed.
 */
import { TraceCollector, withTrace } from '@handy-os/telemetry';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildEstimatorBelt } from '@handy-os/quoting';
import {
  PriceLinesAnswer,
  PolishAnswer,
  ProposalSummaryAnswer,
  createFixtureSkuLookup,
} from '@handy-os/quoting/testing';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { caseReadingSchema, routerOutputSchema } from '../router';
import { specialistOutputSchema, kbPickSchema } from '../scoping-specialist';
import { intakeOutputSchema } from '../quoting-specialist';
import { composerOutputSchema } from '../composer';
import { callReadingSchema } from '../call-reading';
import { callSummarySchema } from '../call-summary';
import { categoryPickSchema, extractionSchema } from '../turn/extract';
import { GATE_TAXONOMY } from '@handy-os/contracts';
import { AnthropicModelClient } from './layer';
import { structuredBody } from './gateway';
import { providerToolDefinition } from './provider-tools';
import { asEstimatorRunner } from '../estimator-runner';

/** Every object in the wire schema is closed, and nothing in it is a constraint the grammar refuses. */
function assertGaContract(value: unknown): void {
  if (Array.isArray(value)) return value.forEach(assertGaContract);
  if (value === null || typeof value !== 'object') return;
  const node = value as Record<string, unknown>;
  if (node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object'))) {
    expect(node.additionalProperties).toBe(false);
  }
  expect(node).not.toHaveProperty('maxItems');
  if (node.minItems !== undefined) expect([0, 1]).toContain(node.minItems);
  for (const key of ['minLength', 'maxLength', 'pattern', 'minimum', 'maximum'])
    expect(node).not.toHaveProperty(key);
  for (const child of Object.values(node)) assertGaContract(child);
}

const outputs: Record<string, z.ZodType> = {
  router: routerOutputSchema,
  caseRouter: caseReadingSchema,
  scoping: specialistOutputSchema,
  knowledge: kbPickSchema,
  intake: intakeOutputSchema,
  callSummary: callSummarySchema,
  composer: composerOutputSchema,
  call: callReadingSchema,
  price: PriceLinesAnswer,
  polish: PolishAnswer,
  proposal: ProposalSummaryAnswer,
  briefCategory: categoryPickSchema,
  ...Object.fromEntries(GATE_TAXONOMY.categories.map((c) => [`brief:${c.id}`, extractionSchema(c.id)])),
};

type ParseRequest = {
  model: string;
  tools?: Array<{ input_schema: unknown }>;
  system: Array<{ type: 'text'; text: string; cache_control?: { type: string; ttl?: string } }>;
  output_config: {
    format: { type: string; schema: unknown; parse: (text: string) => unknown };
    effort?: string;
  };
};

/** A direct client whose SDK answers with `text`, parsed as the SDK's `parse` would parse it. */
function answering(text: string | null, stop = 'end_turn') {
  const requests: ParseRequest[] = [];
  const direct = new AnthropicModelClient();
  Object.assign(direct, {
    client: {
      messages: {
        parse: async (request: ParseRequest) => {
          requests.push(request);
          const content = text == null ? [] : [{ type: 'text', text }];
          return {
            stop_reason: stop,
            content,
            usage: { input_tokens: 11, output_tokens: 7 },
            parsed_output: text == null ? null : request.output_config.format.parse(text),
          };
        },
      },
    },
  });
  return { direct, requests };
}

const specialist = (schema: z.ZodType) => ({
  role: 'specialist' as const,
  model: 'claude-sonnet-5-5',
  effort: 'medium' as const,
  system: 's',
  user: 'u',
  schema,
});

describe('every model output goes to the provider as the SDK renders it', () => {
  it.each(Object.entries(outputs))('sends %s as a closed object on both routes', async (_name, schema) => {
    const { direct, requests } = answering(null, 'refusal');
    expect((await direct.structured(specialist(schema))).refused).toBe(true);
    expect(requests).toHaveLength(1);
    const format = requests[0]!.output_config.format;
    expect(format.type).toBe('json_schema');
    const wire = JSON.parse(JSON.stringify(format.schema));
    expect(wire.type).toBe('object');
    assertGaContract(wire);
    expect(wire).toEqual(zodOutputFormat(schema as never).schema);
    const gateway = structuredBody(specialist(schema), 'anthropic/claude-sonnet-5.5');
    assertGaContract((gateway.response_format as { json_schema: { schema: unknown } }).json_schema.schema);
  });

  it('puts the system prompt under a one-hour cache breakpoint and the effort in the output config', async () => {
    const { direct, requests } = answering('{"a":"yes"}');
    const out = await direct.structured(specialist(z.object({ a: z.string() })));
    expect(out.output).toEqual({ a: 'yes' });
    expect(out.record).toMatchObject({ inputTokens: 11, outputTokens: 7, route: 'direct' });
    expect(requests[0]!.system).toEqual([
      { type: 'text', text: 's', cache_control: { type: 'ephemeral', ttl: '1h' } },
    ]);
    expect(requests[0]!.output_config.effort).toBe('medium');
  });

  it('keeps what the model wrote and the tokens it was billed when the answer does not fit the schema', async () => {
    const { direct } = answering('{"intent":"trust_doubt"}');
    const out = await direct.structured(
      specialist(z.object({ intent: z.enum(['quote_request', 'booking']) })),
    );
    expect(out.output).toBeNull();
    expect(out.failure).toBe('output');
    expect(out.error).toMatch(/Failed to parse structured output/);
    expect(out.raw).toBe('{"intent":"trust_doubt"}');
    expect(out.record).toMatchObject({ inputTokens: 11, outputTokens: 7 });
  });

  it('executes both real estimator tools with named arguments and explicit inactive nulls', async () => {
    const belt = buildEstimatorBelt(createFixtureSkuLookup());
    const build = {
      lines: [
        {
          lineIndex: 0,
          category: 'plumbing_minor',
          time: { minutes: 45, rangeMinutes: [30, 60], confidence: 'medium', note: 'Working isolation.' },
          materials: [],
          procedure: ['Replace cartridge'],
          assumptions: ['Standard fit'],
          flags: [],
        },
      ],
      quoteNotes: [],
    };
    const replies = [
      { tool: 'search_price_list', input: { query: 'cartridge', lines: null, quoteNotes: null } },
      { tool: 'submit_build', input: { query: null, ...build } },
    ];
    let sent = 0;
    const direct = new AnthropicModelClient();
    Object.assign(direct, {
      client: {
        messages: {
          parse: async (request: ParseRequest) => {
            const wire = JSON.parse(JSON.stringify(request.output_config.format.schema));
            assertGaContract(wire);
            expect(request.tools).toHaveLength(belt.tools.length);
            for (const tool of request.tools!) assertGaContract(tool.input_schema);
            const reply = replies[sent++]!;
            const text = JSON.stringify(reply);
            return {
              stop_reason: 'end_turn',
              content: [{ type: 'text', text }],
              usage: { input_tokens: 1, output_tokens: 1 },
              parsed_output: request.output_config.format.parse(text),
            };
          },
        },
      },
    });
    const trace = new TraceCollector();
    const result = await withTrace(trace, () =>
      asEstimatorRunner(direct).run({
        name: 'quote-estimator',
        system: 'Estimate.',
        goal: 'Replace a tap cartridge.',
        tools: belt.tools,
        maxTurns: 3,
        maxTokens: 1000,
      }),
    );
    expect(
      trace
        .since()
        .filter((s) => s.kind === 'tool')
        .map((s) => s.metadata),
    ).toEqual(
      replies.map((reply) => ({
        'gen_ai.operation.name': 'execute_tool',
        'gen_ai.tool.name': reply.tool,
        'gen_ai.tool.type': 'function',
      })),
    );
    expect(result.turns).toBe(2);
    expect(belt.getBuild()).toEqual(build);
    expect(sent).toBe(2);
  });
});

it('serializes strict cached tool definitions on both provider routes', async () => {
  const tool = providerToolDefinition({
    name: 'lookup',
    description: 'Look up an item',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  });
  const call = { ...specialist(z.object({ ok: z.boolean() })), tools: [tool] };
  const { direct, requests } = answering('{"ok":true}');
  await direct.structured(call);
  expect(requests[0]).toMatchObject({
    tools: [{ ...tool, cache_control: { type: 'ephemeral', ttl: '1h' } }],
    tool_choice: { type: 'none' },
  });
  expect(structuredBody(call, 'anthropic/claude-sonnet-5-5')).toMatchObject({
    tools: [
      {
        type: 'function',
        function: { name: tool.name, parameters: tool.input_schema, strict: true },
        cache_control: { type: 'ephemeral', ttl: '1h' },
      },
    ],
    tool_choice: 'none',
  });
});

it('sends every real estimator tool through both routes with supported schemas and local constraints intact', async () => {
  const belt = buildEstimatorBelt(createFixtureSkuLookup());
  const tools = belt.tools.map((tool) =>
    providerToolDefinition({
      name: tool.name,
      description: tool.description,
      inputSchema: z.toJSONSchema(tool.inputSchema, { io: 'input' }) as Parameters<
        typeof providerToolDefinition
      >[0]['inputSchema'],
    }),
  );
  const call = { ...specialist(z.object({ ok: z.boolean() })), tools };
  const { direct, requests } = answering('{"ok":true}');
  await direct.structured(call);
  const wire = JSON.parse(JSON.stringify(requests[0]));
  const gateway = JSON.parse(JSON.stringify(structuredBody(call, 'anthropic/claude-sonnet-5.5')));
  expect(wire.tools).toHaveLength(belt.tools.length);
  expect(gateway.tools).toHaveLength(belt.tools.length);
  for (let i = 0; i < tools.length; i++) {
    assertGaContract(wire.tools[i].input_schema);
    assertGaContract(gateway.tools[i].function.parameters);
    expect(wire.tools[i].strict).toBe(true);
    expect(gateway.tools[i].function.strict).toBe(true);
  }
  expect(wire.tools.at(-1).cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
  expect(gateway.tools.at(-1).cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
  const search = belt.tools.find((tool) => tool.name === 'search_price_list')!;
  expect(search.inputSchema.safeParse({ query: '' }).success).toBe(false);
  const providerSearch = tools.find((tool) => tool.name === search.name)!;
  expect(z.fromJSONSchema(providerSearch.input_schema as never).safeParse({ query: '' }).success).toBe(true);
});
