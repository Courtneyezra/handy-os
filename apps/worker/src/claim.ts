import type { BusinessScope } from '@handy-os/db';

/** Lease ownership is independent of input freshness and stable business action keys. */
export interface ClaimGuard {
  /** Lock and validate the claim in the transaction that performs the protected write. */
  assertCurrent(scope: BusinessScope): Promise<void>;
}

/** The work may still be running, but it no longer has authority to commit it. */
export class LostQueueClaimError extends Error {
  constructor() {
    super('the queue claim is no longer current');
    this.name = 'LostQueueClaimError';
  }
}
