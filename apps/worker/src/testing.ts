/** Scripted V1 door and queue runner for integration checks; never call live providers. */
import type { GrowthDrafter } from '@handy-os/contracts';
import type { PostHog, SearchConsole } from '@handy-os/orchestration';
import { createFakeProviders } from '@handy-os/comms/testing';
import type { Database } from '@handy-os/db';
import { createFakePaymentProvider } from '@handy-os/money';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

export { createV1Door } from './v1-door';

/**
 * Run every job that is due at `clock`, through the production handlers and the real queue, with fake
 * providers and the given drafter for the growth skill. A job a handler queues for now runs in the same call.
 */
export async function runDueQueue(
  db: Database,
  input: {
    clock: () => Date;
    growthDrafter?: GrowthDrafter;
    /** The PostHog client the `growth.posthog` job reads through, and the one business it may read for. */
    postHog?: { client: PostHog; businessId: string };
    /** The Search Console client the `growth.search_console` job reads through. */
    searchConsole?: SearchConsole;
  },
) {
  const providers = createFakeProviders();
  return createWorker({
    db,
    clock: input.clock,
    handlers: queueHandlers({
      db,
      providers,
      comms: { providers, now: input.clock },
      payments: createFakePaymentProvider(),
      clock: input.clock,
      ...(input.growthDrafter ? { growthDrafter: input.growthDrafter } : {}),
      ...(input.searchConsole ? { searchConsole: input.searchConsole } : {}),
      ...(input.postHog
        ? { postHog: input.postHog.client, postHogBusinessId: input.postHog.businessId }
        : {}),
    }),
  }).runDue();
}
