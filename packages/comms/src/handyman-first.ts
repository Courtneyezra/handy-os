/**
 * HANDYMAN FIRST: a problem on a job a handyman holds is his before it is Ben's (the founder's decision of 18 Nov 2026).
 *
 * He is nudged in his app, through the handyman notice (`handyman.notify`), and Ben has the card
 * only if it still stands two working hours after that nudge (`HANDYMAN_FIRST_MINUTES`, ruling 248).
 * Each card keeps its own test of whether it still stands; this is the shared part:
 *
 *   handymanOf             the handyman who holds the job now, or null (nobody: the card is Ben's at once)
 *   nudgeHandyman          the nudge, queued in the caller's transaction, once for its key
 *   handymanFirstDue       when Ben has the card: two working hours on the given clock after the nudge
 *   holdForHandyman        the backstop for a card with no clock of its own (`handyman.backstop`)
 *
 * The cards with a clock of their own come back on it: the stall watch (a customer waiting on his
 * reply), `quote.wait_alert` (a customer waiting on his quote) and `assignment.review` (a job he
 * accepted and has not reviewed). The others come back on `handyman.backstop`: his completion that
 * failed its checks, and a text to his number put on the newest of two jobs.
 */
import {
  HANDYMAN_FIRST_MINUTES,
  type HandymanBackstopReason,
  type HandymanNotifyKind,
} from '@handy-os/contracts';
import { enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { addWorkingMinutes, type WorkingClock } from '@handy-os/scheduling';
import { and, eq, isNull } from 'drizzle-orm';

export { HANDYMAN_FIRST_MINUTES };

const { assignments } = schema;

/** The handyman who holds the job now, or null when nobody does. */
export async function handymanOf(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [lead] = await scope.tx
    .select({ partyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    )
    .limit(1);
  return lead?.partyId ?? null;
}

/** When a problem he was nudged about at `nudgedAt` is Ben's: two working hours later on `clock`. */
export const handymanFirstDue = (nudgedAt: Date, clock: WorkingClock): Date =>
  addWorkingMinutes(nudgedAt, HANDYMAN_FIRST_MINUTES, clock);

/**
 * Queue his nudge in the caller's transaction. `key` makes it this nudge and no other: asked again
 * with the same key, nothing more is queued. `subjectId` keys the notice at the gate, so it must not
 * be the subject of the notice the problem already sent him.
 */
export async function nudgeHandyman(
  scope: BusinessScope,
  input: {
    jobId: string;
    contractorPartyId: string;
    kind: HandymanNotifyKind;
    subjectId: string;
    key: string;
  },
  now: Date,
): Promise<{ enqueued: boolean }> {
  return enqueueJob(
    scope,
    {
      type: 'handyman.notify',
      payload: {
        jobId: input.jobId,
        contractorPartyId: input.contractorPartyId,
        kind: input.kind,
        subjectId: input.subjectId,
      },
      dedupeKey: `handyman.first:${input.key}`,
    },
    now,
  );
}

/**
 * Nudge him and put the card's backstop on the queue: if the problem still stands at
 * `handymanFirstDue`, the backstop raises Ben's card. Both in the caller's transaction.
 */
export async function holdForHandyman(
  scope: BusinessScope,
  input: {
    jobId: string;
    contractorPartyId: string;
    reason: HandymanBackstopReason;
    /** What the backstop reads again: the completion, or the customer's text. */
    subjectId: string;
    /** This hand-over and no other: the nudge and the backstop are queued once for it. */
    key: string;
    /** His nudge. Absent when the caller's own notice tells him (a masked text's relay). */
    notice?: { kind: HandymanNotifyKind; subjectId: string };
    clock: WorkingClock;
  },
  now: Date,
): Promise<{ dueAt: Date }> {
  if (input.notice)
    await nudgeHandyman(
      scope,
      { jobId: input.jobId, contractorPartyId: input.contractorPartyId, ...input.notice, key: input.key },
      now,
    );
  const dueAt = handymanFirstDue(now, input.clock);
  await enqueueJob(
    scope,
    {
      type: 'handyman.backstop',
      payload: { jobId: input.jobId, reason: input.reason, subjectId: input.subjectId },
      dedupeKey: `handyman.backstop:${input.key}`,
      runAt: dueAt,
    },
    now,
  );
  return { dueAt };
}
