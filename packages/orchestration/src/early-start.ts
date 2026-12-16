/**
 * THE writer of a customer's early-start request: her yes to starting inside the 14-day cancellation
 * period (Consumer Contracts Regulations 2013, reg 36), kept on the job's live booking and claim
 * with the words, their version, when she said it and how it came (`EarlyStartHow`).
 *
 * Nothing else sets `early_start_request`, but the checkout, which passes a ticked box from a quote
 * page opened before checkout stopped asking (`earlyStartFor`) into the hold it takes: that is the
 * same record, as version 1.
 */
import { EARLY_START_REQUEST, EARLY_START_YES, type Actor, type EarlyStartHow } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray } from 'drizzle-orm';

const { bookings, jobClaims } = schema;

/** The words and version a request is kept with: version 1 for the older page's tick, else the yes. */
export function earlyStartFor(how: EarlyStartHow): { version: number; wording: string; how: EarlyStartHow } {
  const words = how === 'older_page' ? EARLY_START_REQUEST : EARLY_START_YES;
  return { version: words.version, wording: words.wording, how };
}

export interface EarlyStartRecorded {
  bookings: number;
  claims: number;
}

/**
 * Keeps the yes on every live booking and claim of the job that holds none, and records an event for
 * each row it writes. A yes said twice, or after an older page's tick, is kept once, as first said.
 * The rows are locked while read, so two requests at once cannot both write.
 */
export async function recordEarlyStartRequest(
  scope: BusinessScope,
  input: { jobId: string; how: EarlyStartHow; by: Actor },
  now: Date,
): Promise<EarlyStartRecorded> {
  const request = { ...earlyStartFor(input.how), requestedAt: now.toISOString() };
  // A yes already on a row stays as first said, whichever version it is: nothing later may rewrite what she agreed to.
  const kept = (held: unknown) => !held;
  const done: EarlyStartRecorded = { bookings: 0, claims: 0 };

  const held = await scope.tx
    .select({ id: bookings.id, earlyStartRequest: bookings.earlyStartRequest })
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.jobId, input.jobId),
        inArray(bookings.status, ['held', 'confirmed']),
      ),
    )
    .for('update');
  for (const booking of held.filter((row) => kept(row.earlyStartRequest))) {
    await scope.tx
      .update(bookings)
      .set({ earlyStartRequest: request })
      .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, booking.id)));
    await appendEvent(scope, {
      type: 'booking.early_start_requested',
      actor: input.by,
      subjectId: booking.id,
      payload: { requestVersion: request.version, how: input.how },
      idempotencyKey: `booking.early_start_requested:${booking.id}:${request.version}`,
      occurredAt: now,
      jobId: input.jobId,
    });
    done.bookings += 1;
  }

  const claims = await scope.tx
    .select({ id: jobClaims.id, earlyStartRequest: jobClaims.earlyStartRequest })
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.jobId, input.jobId),
        inArray(jobClaims.status, ['awaiting_payment', 'open', 'claimed']),
      ),
    )
    .for('update');
  for (const claim of claims.filter((row) => kept(row.earlyStartRequest))) {
    await scope.tx
      .update(jobClaims)
      .set({ earlyStartRequest: request })
      .where(and(eq(jobClaims.businessId, scope.businessId), eq(jobClaims.id, claim.id)));
    await appendEvent(scope, {
      type: 'job_claim.early_start_requested',
      actor: input.by,
      subjectId: claim.id,
      payload: { jobId: input.jobId, requestVersion: request.version, how: input.how },
      idempotencyKey: `job_claim.early_start_requested:${claim.id}:${request.version}`,
      occurredAt: now,
      jobId: input.jobId,
    });
    done.claims += 1;
  }
  return done;
}
