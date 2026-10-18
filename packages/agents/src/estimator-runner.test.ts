/**
 * The estimator's tool loop over the desk's model client. A scripted client; no model is called.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { FakeModelClient, type ModelClient } from './models/clients';
import { asEstimatorRunner, asQuotingModel } from './estimator-runner';

describe('the estimator runner', () => {
  it('allows actual tool arguments through the provider output schema before submitting a build', async () => {
    const input = { lines: [{ lineIndex: 0, minutes: 45 }] };
    let submitted: unknown;
    const reply = { tool: 'submit_build', input };
    const fake = new FakeModelClient({ specialist: () => reply });
    const client: ModelClient = {
      async structured(call) {
        // Interpret the actual SDK wire schema, including its strict-object transformation.
        const providerSchema = z.fromJSONSchema(zodOutputFormat(call.schema).schema);
        expect(providerSchema.safeParse(reply)).toMatchObject({ success: true, data: reply });
        return fake.structured(call);
      },
    };
    const result = await asEstimatorRunner(client).run({
      name: 'quote-estimator',
      system: 'Estimate working time.',
      goal: 'Fit one small shelf.',
      maxTurns: 2,
      maxTokens: 1000,
      tools: [
        {
          name: 'submit_build',
          description: 'Submit working minutes.',
          inputSchema: z.object({ lines: z.array(z.object({ lineIndex: z.number(), minutes: z.number() })) }),
          run: async (raw) => {
            submitted = raw;
            return { accepted: true };
          },
        },
      ],
    });
    expect(result.turns).toBe(1);
    expect(submitted).toEqual(input);
  });

  it('runs the belt tool, then stops when submit_build is accepted', async () => {
    const calls: string[] = [];
    const client = new FakeModelClient({
      specialist: ({ n }) =>
        n === 1
          ? { tool: 'search_price_list', input: { query: 'tap cartridge' } }
          : { tool: 'submit_build', input: { lines: [{ lineIndex: 0 }] } },
    });
    const result = await asEstimatorRunner(client).run({
      name: 'quote-estimator',
      system: 'Estimate. Never a price.',
      goal: 'Fix the dripping kitchen tap',
      maxTurns: 4,
      maxTokens: 1000,
      tools: [
        {
          name: 'search_price_list',
          description: 'Search the price list.',
          inputSchema: z.object({ query: z.string() }),
          run: async () => {
            calls.push('search');
            return [];
          },
        },
        {
          name: 'submit_build',
          description: 'Submit the estimate.',
          inputSchema: z.object({ lines: z.array(z.object({ lineIndex: z.number() })) }),
          run: async () => {
            calls.push('submit');
            return { accepted: true };
          },
        },
      ],
    });
    expect(calls).toEqual(['search', 'submit']);
    expect(result.turns).toBe(2);
  });

  it('shows the model every tool schema, and its own refused call on the next step', async () => {
    let tries = 0;
    const client = new FakeModelClient({
      specialist: ({ n }) =>
        n === 1
          ? { tool: 'submit_build', input: { lines: [{ lineIndex: -1 }] } }
          : { tool: 'submit_build', input: { lines: [{ lineIndex: 0 }] } },
    });
    const build = z.object({ lines: z.array(z.object({ lineIndex: z.number() })) });
    await asEstimatorRunner(client).run({
      name: 'quote-estimator',
      system: 'Estimate. Never a price.',
      goal: 'Fix the dripping kitchen tap',
      maxTurns: 4,
      maxTokens: 1000,
      tools: [
        {
          name: 'submit_build',
          description: 'Submit the estimate.',
          inputSchema: build,
          run: async (raw) => {
            tries++;
            const parsed = build.parse(raw);
            if (parsed.lines[0]?.lineIndex !== 0) throw new Error('Line not found');
            return { accepted: true };
          },
        },
      ],
    });
    expect(tries).toBe(2);
    const [first, second] = client.calls;
    expect(first!.tools).toEqual([
      {
        name: 'submit_build',
        description: 'Submit the estimate.',
        strict: true,
        input_schema: zodOutputFormat(build).schema,
      },
    ]);
    expect(second!.user).toContain('You called submit_build with: {"lines":[{"lineIndex":-1}]}');
    expect(second!.user).toMatch(/Tool submit_build returned: \{"refused":/);
  });

  it('throws a max_tokens failure with its own words, so the estimator can retry', async () => {
    const model = asQuotingModel(
      new FakeModelClient({ specialist: () => ({ error: 'stopped at max_tokens' }) }),
    );
    await expect(
      model.structured({
        task: 'price_lines',
        system: 'Price the lines.',
        user: 'one tap',
        schema: z.object({ ok: z.boolean() }),
        maxTokens: 16,
        temperature: 0,
      }),
    ).rejects.toThrow(/max_tokens/);
  });
});
