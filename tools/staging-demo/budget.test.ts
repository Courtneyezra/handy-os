import { describe, expect, it } from 'vitest';
import { demoSpendMeter } from './budget';

// OpenRouter's documented GET /api/v1/key response, with a staging-sized daily allowance.
const daily = {
  limit: 10,
  limit_remaining: 0.81,
  limit_reset: 'daily',
  include_byok_in_limit: true,
  usage: 2.98,
  byok_usage: 0.25,
};

const meterFor = (data: unknown) =>
  demoSpendMeter('invented-staging-key', async () => Response.json({ data }));

describe('the shared staging key’s daily ceiling behind the demo’s £1 guard (milestone 4)', () => {
  it('meters usage on the provider-capped key, including bring-your-own-key usage', async () => {
    await expect(meterFor(daily)()).resolves.toBe(323);
  });

  it('accepts a smaller daily limit on the key', async () => {
    await expect(meterFor({ ...daily, limit: 1 })()).resolves.toBe(323);
  });

  it.each([
    { limit: null },
    { limit: 10.01 },
    { limit: 110, limit_reset: null },
    { limit_reset: 'weekly' },
    { include_byok_in_limit: false },
  ])('refuses unsuitable provider limits (%o)', async (override) => {
    await expect(meterFor({ ...daily, ...override })()).rejects.toThrow('daily key limit of $10 or less');
  });

  it('refuses a first stage when less than one projected run remains', async () => {
    await expect(meterFor({ ...daily, limit_remaining: 0.39 })()).rejects.toThrow(
      'less than one projected demo',
    );
  });
});
