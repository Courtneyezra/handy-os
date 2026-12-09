/**
 * The Services chip's read, `GET /v1/desk/services`: what is left on each prepaid service, from the
 * same levels the balance alarms warn at. Nothing is stored; a read is reused for 5 minutes, the
 * alarm's own clock, so the desk never hammers a provider.
 */
import { BALANCE_LEVELS, BalanceReadError, type ServiceBalance } from '@handy-os/comms';
import { PROCESSORS } from '@handy-os/compliance';
import type { ServiceHealthState, ServicesView } from '@handy-os/contracts';

export type ServiceReaders = Record<string, () => Promise<ServiceBalance>>;

const CACHE_MS = 5 * 60_000;
/** OpenRouter's alarm warns at $10 and $3 (credit-alarm.ts keeps its own copy). */
const LEVELS: Record<string, readonly number[]> = { ...BALANCE_LEVELS, OpenRouter: [3, 10] };
const TOP_UP: Record<string, string> = {
  Twilio: 'https://console.twilio.com/us1/billing/manage-billing/billing-overview',
  OpenRouter: 'https://openrouter.ai/settings/credits',
  Deepgram: 'https://console.deepgram.com/billing',
};
/** Twilio's codes for a suspended account; a refused read from either is "out", not "cannot read". */
const SUSPENDED_CODES = [20005, 10001];

export function stateOf(name: string, balance: ServiceBalance): ServiceHealthState {
  if (balance.amount <= 0) return 'out';
  const [veryLow = 0, low = 0] = LEVELS[name] ?? [];
  return balance.amount < veryLow ? 'very_low' : balance.amount < low ? 'low' : 'fine';
}

async function readOne(name: string, read: () => Promise<ServiceBalance>, at: string) {
  const row = { name, topUpUrl: TOP_UP[name]!, readAt: at };
  try {
    const balance = await read();
    return { ...row, state: stateOf(name, balance), amount: balance.amount, currency: balance.currency };
  } catch (error) {
    const suspended =
      error instanceof BalanceReadError && error.code !== null && SUSPENDED_CODES.includes(error.code);
    return {
      ...row,
      state: suspended ? ('out' as const) : ('cannot_read' as const),
      amount: null,
      currency: null,
    };
  }
}

/** Services that bill by plan or use, so there is nothing to top up. */
const BILLED_BY_PLAN = PROCESSORS.filter(
  (processor) => processor.status === 'in_use' && !(processor.name in TOP_UP),
).map((processor) => processor.name);

/** A reader of the view that reuses what it read for 5 minutes, and shares a read already under way. */
export function servicesReader(readers: ServiceReaders | undefined, now: () => Date = () => new Date()) {
  let kept: { at: number; view: Promise<ServicesView> } | null = null;
  return (): Promise<ServicesView> => {
    const at = now();
    if (kept && at.getTime() - kept.at < CACHE_MS) return kept.view;
    const view = Promise.all(
      Object.entries(readers ?? {}).map(([name, read]) => readOne(name, read, at.toISOString())),
    ).then((services) => ({ services, billedByPlan: BILLED_BY_PLAN }));
    kept = { at: at.getTime(), view };
    return view;
  };
}
