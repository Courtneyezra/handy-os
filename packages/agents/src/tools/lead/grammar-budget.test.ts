/**
 * Every lead round sends the state's strict tools and the closing answer's output format, and the
 * provider compiles them into one grammar before the model runs. A grammar over its limit is a 400
 * on every round, so no reply goes at all: on main at 3fc27c10 (23 Oct 2026) each round of the
 * captain's TV and Ring doorbell bench was refused with "compiled grammar is too large", the
 * customer had "Hi, how can I help?" and then silence. This measures each state's request offline,
 * against budgets no live call is needed to check.
 *
 * The budget. The provider publishes 20 strict tools, 24 optional parameters and 16 union-typed
 * parameters per request, and says a request inside all three can still be refused as too complex
 * (platform.claude.com, structured outputs, "Schema complexity limits"). The refusal above came at
 * 12 unions, well inside 16, so the published 16 is no guard. What we know from live runs:
 *
 *   11 unions   compiled: chat_scoping before update_brief's nullable settled_questions (PR 139),
 *               and the bench probe build without it.
 *   12 unions   refused, every round: chat_scoping at 3fc27c10, kept as the fixture below.
 *   10 unions   chat_scoping with record_home_issue as its tenth tool: compiled, 7 Dec 2026, one
 *               live enquiry through the desk, four lead rounds accepted on the primary model.
 *               Its parameters are all required so it adds no union.
 *
 * So the union budget is 10, one in hand below the last count that compiled. Depth and listed
 * values are held at what compiled: the SDK's output helper renders a zod enum into the
 * description, so the grammar carries no listed values today. Raising any budget needs a live run
 * that shows the bigger request compiling; the run and its date go in the table above.
 */
import { GATE_TAXONOMY } from '@handy-os/contracts';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { describe, expect, it } from 'vitest';
import { grammarLoad, type GrammarLoad, type ProviderToolDefinition } from '../../models/provider-tools';
import { loadStateConfigFile } from '../../turn/config';
import { LeadTurnAnswer } from '../../turn/loop';
import { leadToolDefinitions } from './index';
import { extractionSchema } from '../../turn/extract';
import tooLarge from './grammar-too-large.fixture.json' with { type: 'json' };

const BUDGET: GrammarLoad = { strictTools: 20, optional: 24, unions: 10, depth: 3, enumValues: 0 };

const finalFormat = zodOutputFormat(
  LeadTurnAnswer as unknown as Parameters<typeof zodOutputFormat>[0],
).schema;

const over = (load: GrammarLoad) =>
  (Object.keys(BUDGET) as (keyof GrammarLoad)[]).filter((k) => load[k] > BUDGET[k]);

describe("the lead agent's requests as the provider compiles them", () => {
  it('stays within the grammar budget in every state, for every category and a reopened field', () => {
    for (const entry of loadStateConfigFile().entries) {
      for (const category of [null, ...GATE_TAXONOMY.categories.map((c) => c.id)]) {
        const load = grammarLoad(leadToolDefinitions(entry.tools, category, ['reopened_key']), finalFormat);
        expect(over(load), `${entry.state} / ${category ?? 'no category'}: ${JSON.stringify(load)}`).toEqual(
          [],
        );
      }
    }
  });

  // Live refusal req_011CgK7jfeirKU9f7EQMDeyh, 23 Oct 2026: adding job
  // to each fact exceeded the compiled grammar despite passing the numeric budget.
  it('emits the four-property brief fact protocol in every state and category', () => {
    for (const entry of loadStateConfigFile().entries) {
      for (const category of [null, ...GATE_TAXONOMY.categories.map((c) => c.id)]) {
        const tool = leadToolDefinitions(entry.tools, category, ['reopened_key']).find(
          (tool) => tool.name === 'update_brief',
        );
        if (!tool) continue;
        const schema = tool.input_schema as unknown as {
          properties: {
            fields: {
              items: {
                properties: Record<string, unknown>;
                required: string[];
                additionalProperties: boolean;
              };
            };
          };
        };
        const item = schema.properties.fields.items;
        expect(Object.keys(item.properties).sort()).toEqual([
          'confidence',
          'evidence_message',
          'key',
          'value',
        ]);
        expect([...item.required].sort()).toEqual(['confidence', 'evidence_message', 'key', 'value']);
        expect(item.additionalProperties).toBe(false);
      }
    }
  });

  // Live extraction refusal req_011CgKAX2zMWhrP6fjcv18Dj, 23 Oct 2026.
  it('keeps extraction within the same budget regardless of the listed jobs', () => {
    const baseline = grammarLoad(
      [],
      zodOutputFormat(extractionSchema('odd_jobs') as unknown as Parameters<typeof zodOutputFormat>[0])
        .schema,
    );
    for (const category of GATE_TAXONOMY.categories.map((c) => c.id)) {
      for (const jobs of [null, 'fit door; fit curtain pole; paint room; mount tv; hang picture']) {
        const format = zodOutputFormat(
          extractionSchema(category, jobs) as unknown as Parameters<typeof zodOutputFormat>[0],
        ).schema;
        const load = grammarLoad([], format);
        expect(over(load), `${category}: ${JSON.stringify(load)}`).toEqual([]);
        expect(load).toEqual(baseline);
      }
    }
  });

  it('refuses the request that was refused live: chat_scoping at 3fc27c10, TV mounting', () => {
    const load = grammarLoad(
      tooLarge.tools as Pick<ProviderToolDefinition, 'input_schema' | 'strict'>[],
      finalFormat,
    );
    expect(load.unions).toBe(12);
    expect(over(load)).toEqual(['unions']);
  });

  it('counts what the provider counts: a nullable, an anyOf and a type array are each a union', () => {
    const tool = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
      strict: true as const,
      input_schema: { type: 'object' as const, properties, required, additionalProperties: false as const },
    });
    expect(
      grammarLoad([
        tool({
          a: { type: ['string', 'null'] },
          b: { anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }] },
          c: { type: 'object', properties: { d: { type: 'string', enum: ['x', 'y'] } }, required: [] },
        }),
      ]),
    ).toEqual({ strictTools: 1, optional: 1, unions: 2, depth: 2, enumValues: 2 });
  });
});

describe('the offer mention while an offer is live (HAO-723)', () => {
  const update = (live: boolean) =>
    leadToolDefinitions(['update_brief'], null, [], live)[0]! as unknown as {
      description: string;
      input_schema: { properties: Record<string, unknown> };
    };

  it('adds one plain field and a sentence only while an offer is live, and nothing otherwise', () => {
    expect(Object.keys(update(false).input_schema.properties)).not.toContain('offer_mention_message');
    expect(update(false).description).not.toMatch(/offer/i);
    expect(Object.keys(update(true).input_schema.properties)).toContain('offer_mention_message');
    expect(update(true).description).toMatch(/offer_mention_message/);
  });

  it('stays within the grammar budget in every state and category with the field added', () => {
    for (const entry of loadStateConfigFile().entries) {
      for (const category of [null, ...GATE_TAXONOMY.categories.map((c) => c.id)]) {
        const load = grammarLoad(
          leadToolDefinitions(entry.tools, category, ['reopened_key'], true),
          finalFormat,
        );
        expect(over(load), `${entry.state} / ${category ?? 'no category'}: ${JSON.stringify(load)}`).toEqual(
          [],
        );
      }
    }
  });
});
