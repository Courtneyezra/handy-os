/**
 * Intent (the captain's, for part provider-portability of HAO-1419): the model layer stops assuming
 * Claude without changing any production request. Every request body the gateway route sends today
 * for the lead agent's tool loop and for each stable prompt, on each Claude model in use, is
 * pinned as a digest taken from main before the schema renderer, per-model effort and per-model
 * cache marks changed. Regenerate with `WRITE_GOLDEN=1` only for a change meant to alter a request.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { GATE_TAXONOMY } from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';
import { loadStateConfigFile } from '../turn/config';
import { LeadTurnAnswer } from '../turn/loop';
import { categoryPickSchema, extractionSchema } from '../turn/extract';
import { leadToolDefinitions } from '../tools/lead/index';
import { STABLE_PROMPTS } from './prewarm';
import { gatewaySlug, stepBody, structuredBody } from './gateway';
import { strictSchemaOfJson, strictSchemaOfZod } from './schema-render';

const GOLDEN = new URL('./request-bodies.golden.json', import.meta.url);
const CLAUDE = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] as const;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function bodies(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const model of CLAUDE) {
    const slug = gatewaySlug(model)!;
    for (const entry of loadStateConfigFile().entries) {
      for (const category of [null, ...GATE_TAXONOMY.categories.map((c) => c.id)]) {
        const tools = leadToolDefinitions(entry.tools, category, ['reopened_key']);
        out[`step ${model} ${entry.state} ${category ?? '-'}`] = digest(
          stepBody(
            {
              role: 'lead',
              model,
              effort: 'high',
              system: 'system',
              messages: [{ role: 'user', text: 'hello' }],
              tools,
              final: LeadTurnAnswer,
            },
            slug,
          ),
        );
      }
    }
    const schemas = [
      ...STABLE_PROMPTS.map((p) => [p.name, p.schema] as const),
      ['extraction', extractionSchema('any')] as const,
      ['category pick', categoryPickSchema] as const,
    ];
    for (const [name, schema] of schemas) {
      for (const effort of ['low', 'medium', 'high'] as const) {
        out[`structured ${model} ${name} ${effort}`] = digest(
          structuredBody({ role: 'specialist', model, effort, system: 'system', user: 'user', schema }, slug),
        );
      }
    }
  }
  return out;
}

describe('request bodies of the built skills', () => {
  it('are byte for byte what main sent before the portability change', () => {
    const now = bodies();
    if (process.env.WRITE_GOLDEN) writeFileSync(GOLDEN, `${JSON.stringify(now, null, 1)}\n`);
    expect(now).toEqual(JSON.parse(readFileSync(GOLDEN, 'utf8')));
  });

  it("render every schema as the provider SDK's own helpers do", () => {
    for (const [name, schema] of [
      ['lead answer', LeadTurnAnswer],
      ['extraction', extractionSchema('any')],
      ['category pick', categoryPickSchema],
      ...STABLE_PROMPTS.map((p) => [p.name, p.schema] as const),
    ] as const) {
      expect(strictSchemaOfZod(schema), name).toEqual(
        zodOutputFormat(schema as unknown as Parameters<typeof zodOutputFormat>[0]).schema,
      );
    }
    const tool = {
      type: 'object' as const,
      properties: {
        n: { type: 'integer', minimum: 2 },
        at: { type: 'string', format: 'date-time' },
        s: { type: 'string', format: 'phone' },
      },
      required: ['n'],
    };
    expect(strictSchemaOfJson(tool)).toEqual(
      jsonSchemaOutputFormat(tool as Parameters<typeof jsonSchemaOutputFormat>[0]).schema,
    );
  });
});

describe('a model from another company in the same request', () => {
  const call = {
    role: 'lead' as const,
    model: 'gemini-4-hydrogen',
    effort: 'extra-high' as const,
    system: 'system',
    messages: [{ role: 'user' as const, text: 'hello' }],
    tools: leadToolDefinitions(['update_brief'] as never, null, []),
    final: LeadTurnAnswer,
  };

  it('asks Hydrogen for its own top level and sends it no cache mark', () => {
    const body = stepBody(call, gatewaySlug('gemini-4-hydrogen')!);
    expect(body.model).toBe('google/gemini-4-hydrogen');
    expect(body.reasoning).toEqual({ effort: 'xhigh' });
    expect(JSON.stringify(body)).not.toContain('cache_control');
  });

  it('gives a Claude model its highest level for extra-high and keeps its cache marks', () => {
    const body = stepBody({ ...call, model: 'claude-opus-5-5' }, gatewaySlug('claude-opus-5-5')!);
    expect(body.reasoning).toEqual({ effort: 'high' });
    expect(JSON.stringify(body)).toContain('cache_control');
  });
});
