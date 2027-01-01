/** Scripted V1 door and queue runner for integration checks; never call live providers. */
import type { GrowthDrafter } from '@handy-os/contracts';
import { createFakeProviders } from '@handy-os/comms/testing';
import type { Database } from '@handy-os/db';
import type { MapsRankConfig } from '@handy-os/orchestration';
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
  input: { clock: () => Date; growthDrafter?: GrowthDrafter; mapsRank?: MapsRankConfig | null },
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
      ...(input.mapsRank ? { mapsRank: input.mapsRank } : {}),
    }),
  }).runDue();
}
