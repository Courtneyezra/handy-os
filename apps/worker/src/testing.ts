/** Scripted V1 door and queue runner for integration checks; never call live providers. */
import type { GrowthDrafter } from '@handy-os/contracts';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import type { Database } from '@handy-os/db';
import { createFakePaymentProvider } from '@handy-os/money';
import type { FoundWorkDeps } from './found-work';
import { queueHandlers } from './handlers';
import type { QuoteAgentLaneDeps } from './quote-agent-lane';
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
    /** The providers a journey reads what was sent from; fresh ones when absent. */
    providers?: FakeProviders;
    quoteAgent?: QuoteAgentLaneDeps;
    describeMedia?: FoundWorkDeps['describe'];
    webBaseUrl?: string;
  },
) {
  const providers = input.providers ?? createFakeProviders();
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
      ...(input.quoteAgent ? { quoteAgent: input.quoteAgent } : {}),
      ...(input.describeMedia ? { describeMedia: input.describeMedia } : {}),
      ...(input.webBaseUrl ? { webBaseUrl: input.webBaseUrl } : {}),
    }),
  }).runDue();
}
