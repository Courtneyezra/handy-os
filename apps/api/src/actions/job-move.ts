/**
 * Ben moves a booked job. The rule is `moveBookedJob`'s (@handy-os/orchestration); this file says no
 * when he may not, sends the customer the link when the move is to another day, and turns the result
 * into what the screen is told.
 *
 * To another handyman, nothing is sent from here: the chain's own queue work notifies whoever is
 * offered it, and the customer hears "Your handyman is now {name}" once somebody takes it. To
 * another day, the link is sent through the one outbound gate after the move has been recorded, and
 * a link that could not be sent is on Ben's queue, never dropped.
 */
import type { MoveJobRefusal, MoveJobRequest, MoveJobResult } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import { sendDayMoveLink, type GateDeps } from '@handy-os/comms';
import { PermissionDeniedError, type Principal } from '@handy-os/identity';
import { JobMoveRefusedError, JobNotFoundError, moveBookedJob } from '@handy-os/orchestration';

/** What sends the link: the gate, and the address a quote link's token opens at. */
export type JobMoveNotices = GateDeps & { quoteLinkUrl(token: string): string };

/** A refusal the route turns into a status. Anything else is a fault. */
export class JobMoveError extends Error {
  constructor(
    readonly status: 403 | 404 | 409 | 503,
    readonly code: MoveJobRefusal | 'forbidden' | 'not_found' | 'notices_not_configured',
  ) {
    super(code);
    this.name = 'JobMoveError';
  }
}

export async function moveDeskJob(
  db: Database,
  principal: Principal,
  jobId: string,
  body: MoveJobRequest,
  now: Date,
  notices: JobMoveNotices | null,
): Promise<MoveJobResult> {
  // Nothing is recorded as asked for when the asking could not reach the customer at all.
  if (body.to === 'day' && !notices) throw new JobMoveError(503, 'notices_not_configured');
  let moved;
  try {
    moved = await withBusiness(db, principal, (scope) =>
      moveBookedJob(scope, { jobId, to: body.to, reason: body.reason, by: principal }, now),
    );
  } catch (error) {
    if (error instanceof JobMoveRefusedError) throw new JobMoveError(409, error.reason);
    if (error instanceof JobNotFoundError) throw new JobMoveError(404, 'not_found');
    if (error instanceof PermissionDeniedError) throw new JobMoveError(403, 'forbidden');
    throw error;
  }
  if (moved.to === 'handyman')
    // Back up on the Feed for another handyman to claim; with nothing to post, it is Ben's.
    return { jobId, to: 'handyman', outcome: moved.claimId ? 'offered' : 'with_ben' };
  const { asked } = moved;
  const sent = await sendDayMoveLink(
    db,
    principal,
    {
      jobId,
      bookingId: asked.bookingId,
      customerPartyId: asked.customerPartyId,
      url: `${notices!.quoteLinkUrl(asked.token)}#change-date`,
      round: asked.round,
    },
    { ...notices!, now: () => now },
  );
  return { jobId, to: 'day', outcome: sent.outcome === 'sent' ? 'link_sent' : 'link_held' };
}
