/**
 * THE BOOKING SKILL's dispatch tool, which takes the `unassigned` card off Ben's pile for a paid job
 * nobody claimed in 30 minutes. The skill acts first and raises the card only when its own step did
 * not work, as aftercare does for a complaint:
 *
 *   offer_job_round  the job goes back up on the Feed, so every eligible handyman is alerted again
 *                    (`putBackOnFeed`, then `picks.alert` for the new claim). The unclaimed alert queued
 *                    with that repost raises Ben's card if it is still unclaimed 30 minutes later, so
 *                    a second alert no handyman received still reaches him.
 *
 * The act is recorded as a decision with its reason. At never the tool stands down and the card goes
 * up at once. It prices nothing, promises no handyman and sends nothing to a customer.
 */
import type { BusinessScope } from '@handy-os/db';
import {
  BOOKING_AGENT_ACTOR,
  bookingStanding,
  hasBookingDecision,
  recordBookingDecision,
} from './booking-skill';
import { alertUnclaimed, putBackOnFeed } from './picks';

/**
 * A paid job still unclaimed 30 minutes after it went up. The first time, the skill puts it back up
 * on the Feed and alerts the handymen again; the alert queued with that repost is the second, and
 * the only one that raises Ben's `unassigned` card. A job the skill has already offered round, a tool
 * at never, or a job that cannot go back up, is Ben's at once. The card itself is `alertUnclaimed`'s.
 */
export async function alertUnclaimedOrOfferRound(
  scope: BusinessScope,
  claimId: string,
  now: Date,
): Promise<'offered' | 'alerted' | 'skipped'> {
  return alertUnclaimed(scope, claimId, now, async (claim) => {
    const standing = await bookingStanding(scope, 'offer_job_round', claim.jobId);
    // The paid checkout the claim came from stays the same through every repost of it.
    const visit = claim.checkoutId ?? 'first';
    if (!standing || (await hasBookingDecision(scope, claim.jobId, 'offer_job_round', visit))) {
      return false;
    }
    const again = await putBackOnFeed(
      scope,
      { jobId: claim.jobId, by: BOOKING_AGENT_ACTOR, raiseCard: false },
      now,
    );
    if (!again) return false;
    await recordBookingDecision(scope, {
      tool: 'offer_job_round',
      jobId: claim.jobId,
      standing,
      rationale:
        'nobody claimed the paid job in half an hour, so it goes back up and every handyman is alerted again',
      visit,
      key: claim.jobId,
      at: now,
      arguments: { claimId: again.claimId },
    });
    return true;
  });
}
