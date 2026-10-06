/**
 * The offer chain's notifier, through the outbound gate. An offer becomes a handyman notice.
 * A job handed to the operator is Ben's queue: nothing is sent for that.
 *
 * With no providers the notifier does nothing, so a test of the chain can run without a channel.
 */
import { notifyHandyman } from '@handy-os/comms';
import type { Providers } from '@handy-os/comms';
import type { Database } from '@handy-os/db';
import type { MatchingNotifier } from '@handy-os/orchestration';

export function createHandymanNotifier(db: Database, providers: Providers | null): MatchingNotifier {
  return {
    async offerMade(notice) {
      if (!providers) return;
      await notifyHandyman(
        db,
        { businessId: notice.businessId },
        {
          jobId: notice.jobId,
          contractorPartyId: notice.contractorPartyId,
          kind: 'offer',
          idempotencyKey: notice.idempotencyKey,
        },
        { providers },
      );
    },
    async jobUnassigned() {
      // The hand-off is the exceptions queue. No message.
    },
  };
}
