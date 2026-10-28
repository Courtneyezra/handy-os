/**
 * The offer chain's notifier, through the outbound gate. An offer becomes a handyman notice.
 * A job handed to the operator is Ben's queue: nothing is sent for that.
 *
 * With no providers the notice is held for Ben, rather than reported as sent.
 */
import { notifyHandyman } from '@handy-os/comms';
import type { Providers } from '@handy-os/comms';
import type { Database } from '@handy-os/db';
import type { MatchingNotifier } from '@handy-os/orchestration';

export function createHandymanNotifier(
  db: Database,
  providers: Providers | null,
  now: () => Date = () => new Date(),
): MatchingNotifier {
  return {
    async offerMade(notice) {
      const result = await notifyHandyman(
        db,
        { businessId: notice.businessId },
        {
          jobId: notice.jobId,
          contractorPartyId: notice.contractorPartyId,
          kind: 'offer',
          answerWithinMinutes: notice.answerWithinMinutes,
          idempotencyKey: notice.idempotencyKey,
        },
        { providers, now },
      );
      return result.outcome === 'sent' ? 'sent' : 'held';
    },
    async jobUnassigned() {
      // The hand-off is the exceptions queue. No message.
    },
  };
}
