import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildEstimatorBelt } from '@handy-os/quoting';
import {
  PriceLinesAnswer,
  PolishAnswer,
  ProposalSummaryAnswer,
  createFixtureSkuLookup,
} from '@handy-os/quoting/testing';
import { routerOutputSchema } from '../router';
import { specialistOutputSchema, kbPickSchema } from '../scoping-specialist';
import { intakeOutputSchema } from '../quoting-specialist';
import { composerOutputSchema } from '../composer';
import { callReadingSchema } from '../call-reading';
import { SCOPING_TOOLS } from '../tools/scoping-server';
import { QUOTING_TOOLS } from '../tools/quoting-server';
import { SHARED_READ_TOOLS } from '../tools/shared-reads';
import { AnthropicModelClient } from './layer';
import { structuredBody } from './gateway';
import { asEstimatorRunner } from '../estimator-runner';
import { flatOutputSchema } from './output-schema';

/** Inspect the serialized request contract, never implementation text. */
function assertFlat(value: unknown): void {
  if (Array.isArray(value)) return value.forEach(assertFlat);
  if (value === null || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    expect(['anyOf', 'oneOf', '$defs', '$ref']).not.toContain(key);
    assertFlat(child);
  }
}

const outputs: Record<string, z.ZodType> = {
  router: routerOutputSchema,
  scoping: specialistOutputSchema,
  knowledge: kbPickSchema,
  intake: intakeOutputSchema,
  composer: composerOutputSchema,
  call: callReadingSchema,
  price: PriceLinesAnswer,
  polish: PolishAnswer,
  proposal: ProposalSummaryAnswer,
};

describe('every model output uses the flat provider contract', () => {
  it.each(Object.entries(outputs))(
    'sends %s without alternatives or definitions on either route',
    async (_name, schema) => {
      let sent = 0;
      const direct = new AnthropicModelClient();
      Object.assign(direct, {
        client: {
          messages: {
            create: async (request: { output_config: { format: { schema: unknown } } }) => {
              const wire = JSON.parse(JSON.stringify(request.output_config.format.schema));
              assertFlat(wire);
              expect(wire.type).toBe('object');
              sent++;
              return { stop_reason: 'refusal', content: [], usage: { input_tokens: 1, output_tokens: 1 } };
            },
          },
        },
      });
      const call = {
        role: 'specialist' as const,
        model: 'claude-sonnet-5',
        effort: 'medium' as const,
        system: 's',
        user: 'u',
        schema,
      };
      expect((await direct.structured(call)).refused).toBe(true);
      expect(sent).toBe(1);
      const gateway = structuredBody(call, 'anthropic/claude-sonnet-5');
      assertFlat(gateway.response_format);
    },
  );

  it('validates every current tool input contract', () => {
    for (const tool of [...SCOPING_TOOLS, ...QUOTING_TOOLS, ...SHARED_READ_TOOLS])
      assertFlat(tool.inputSchema);
    for (const tool of buildEstimatorBelt(createFixtureSkuLookup()).tools)
      assertFlat(flatOutputSchema(z.toJSONSchema(tool.inputSchema)));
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
          create: async (request: { output_config: { format: { schema: unknown } } }) => {
            const wire = JSON.parse(JSON.stringify(request.output_config.format.schema));
            assertFlat(wire);
            const reply = replies[sent++]!;
            expect(z.fromJSONSchema(wire).safeParse(reply).success).toBe(true);
            return {
              stop_reason: 'end_turn',
              content: [{ type: 'text', text: JSON.stringify(reply) }],
              usage: { input_tokens: 1, output_tokens: 1 },
            };
          },
        },
      },
    });
    const result = await asEstimatorRunner(direct).run({
      name: 'quote-estimator',
      system: 'Estimate.',
      goal: 'Replace a tap cartridge.',
      tools: belt.tools,
      maxTurns: 3,
      maxTokens: 1000,
    });
    expect(result.turns).toBe(2);
    expect(belt.getBuild()).toEqual(build);
    expect(sent).toBe(2);
  });

  it('preserves nullable object, enum, array and primitive values while inlining reused definitions', () => {
    const shared = z.object({ name: z.string() });
    const schema = z.object({
      first: shared,
      second: shared.nullable(),
      kind: z.enum(['a', 'b']).nullable(),
      names: z.array(z.string()).nullable(),
      minutes: z.number().nullable(),
    });
    const flat = flatOutputSchema(z.toJSONSchema(schema, { reused: 'ref' }));
    assertFlat(flat);
    const parser = z.fromJSONSchema(flat);
    expect(
      parser.safeParse({ first: { name: 'Example' }, second: null, kind: null, names: null, minutes: null })
        .success,
    ).toBe(true);
    expect(
      parser.safeParse({
        first: { name: 'Example' },
        second: { name: 'Other' },
        kind: 'a',
        names: ['x'],
        minutes: 45,
      }).success,
    ).toBe(true);
    expect(
      parser.safeParse({
        first: { name: 'Example' },
        second: { name: 1 },
        kind: 'c',
        names: [1],
        minutes: '45',
      }).success,
    ).toBe(false);
  });

  it('refuses non-nullable alternative shapes before sending a provider request', async () => {
    let sent = 0;
    const direct = new AnthropicModelClient();
    Object.assign(direct, {
      client: {
        messages: {
          create: async () => {
            sent++;
            throw new Error('must not send');
          },
        },
      },
    });
    const result = await direct.structured({
      role: 'specialist',
      model: 'claude-sonnet-5',
      effort: 'medium',
      system: 's',
      user: 'u',
      schema: z.union([z.object({ a: z.string() }), z.object({ b: z.number() })]),
    });
    expect(result.output).toBeNull();
    expect(result.error).toContain('plain object');
    expect(sent).toBe(0);
  });
});
