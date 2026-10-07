/**
 * The estimator's tool loop over the desk's model client. A scripted client; no model is called.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FakeModelClient } from './models/clients';
import { asEstimatorRunner, asQuotingModel } from './estimator-runner';

describe('the estimator runner', () => {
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
