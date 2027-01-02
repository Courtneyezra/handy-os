import { z } from 'zod';
import { PROJECTED_PENCE } from './run';

/**
 * The most the shared staging key may spend in a day, in US dollars, as OpenRouter enforces it. The
 * key also serves the playground and crew checks, so it is not the demo's own £1: that is the spend
 * guard's, checked between stages. This ceiling bounds what a stage can spend before the guard runs.
 */
export const KEY_DAILY_CEILING_USD = 10;
const cappedKey = z.object({
  data: z.object({
    limit: z.number().positive().max(KEY_DAILY_CEILING_USD),
    limit_reset: z.literal('daily'),
    limit_remaining: z.number().nonnegative(),
    include_byok_in_limit: z.literal(true),
    usage: z.number().nonnegative(),
    byok_usage: z.number().nonnegative(),
  }),
});

export class DemoBudgetRefusal extends Error {}

/** Read spend on the inference key itself; account-wide credits require a management key. */
export function demoSpendMeter(key: string, fetchKey: typeof fetch = fetch): () => Promise<number> {
  let first = true;
  return async () => {
    const response = await fetchKey('https://openrouter.ai/api/v1/key', {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(20_000),
    }).catch(() => {
      throw new DemoBudgetRefusal('could not read the OpenRouter key limit');
    });
    if (!response.ok) throw new DemoBudgetRefusal(`OpenRouter key limit check answered ${response.status}`);
    const keyStatus = cappedKey.safeParse(await response.json().catch(() => null));
    if (!keyStatus.success) {
      throw new DemoBudgetRefusal(
        `OpenRouter needs a daily key limit of $${KEY_DAILY_CEILING_USD} or less including BYOK`,
      );
    }
    const { limit_remaining: remaining, usage, byok_usage: byok } = keyStatus.data.data;
    if (first && remaining * 100 < PROJECTED_PENCE) {
      throw new DemoBudgetRefusal('the OpenRouter key has less than one projected demo run left today');
    }
    first = false;
    return Math.round((usage + byok) * 100);
  };
}
