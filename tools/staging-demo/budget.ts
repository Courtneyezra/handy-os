import { z } from 'zod';
import { DAILY_CAP_GBP, PROJECTED_PENCE } from './run';

// Treat each USD credit as a pound to keep the provider ceiling below the requested GBP cap.
const providerCapUsd = DAILY_CAP_GBP;
const cappedKey = z.object({
  data: z.object({
    limit: z.number().positive().max(providerCapUsd),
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
      throw new DemoBudgetRefusal('OpenRouter needs a daily key limit of $1 or less including BYOK');
    }
    const { limit_remaining: remaining, usage, byok_usage: byok } = keyStatus.data.data;
    if (first && remaining * 100 < PROJECTED_PENCE) {
      throw new DemoBudgetRefusal('the OpenRouter key has less than one projected demo run left today');
    }
    first = false;
    return Math.round((usage + byok) * 100);
  };
}
