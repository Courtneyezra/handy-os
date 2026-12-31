/**
 * THE writer of a customer's early-start request: her yes to starting inside the 14-day cancellation
 * period (Consumer Contracts Regulations 2013, reg 36), kept on the job's live booking and claim
 * with the words, their version, when she said it and how it came (`EarlyStartHow`).
 *
 * Nothing else sets `early_start_request`, but the checkout, which passes a ticked box from a quote
 * page opened before checkout stopped asking (`earlyStartFor`) into the hold it takes: that is the
 * same record, as version 1.
 */
import {
  EARLY_START_REQUEST,
  EARLY_START_YES_VERSION,
  type Actor,
  type EarlyStartHow,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { loadJobBooking } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';

import { liveClaimOf, lockJob } from './picks';

const { bookings, jobClaims } = schema;

/** An older page's tick, kept as version 1 with its own words. */
export function earlyStartFor(how: 'older_page') {
  return { version: EARLY_START_REQUEST.version, wording: EARLY_START_REQUEST.wording, how };
}

/**
 * What a yes is recorded from: an older page's tick (its words are version 1's), or a yes given in
 * the message or at the door, which carries the exact words that message or prompt showed.
 */
export type EarlyStartInput =
  | { jobId: string; how: 'older_page'; by: Actor }
  | { jobId: string; how: Exclude<EarlyStartHow, 'older_page'>; wording: string; by: Actor };

export interface EarlyStartRecorded {
  bookings: number;
  claims: number;
}

/**
 * Keeps the yes on every live booking and claim of the job that holds none, and records an event for
 * each row it writes. A yes said twice, or after an older page's tick, is kept once, as first said.
 * The job is locked first, so two requests at once cannot both write.
 */
export async function recordEarlyStartRequest(
  scope: BusinessScope,
  input: EarlyStartInput,
  now: Date,
): Promise<EarlyStartRecorded> {
  const words =
    input.how === 'older_page'
      ? earlyStartFor('older_page')
      : { version: EARLY_START_YES_VERSION, wording: input.wording, how: input.how };
  if (!words.wording.trim()) throw new Error('A yes is kept with the words it was given in');
  const request = { ...words, requestedAt: now.toISOString() };
  const done: EarlyStartRecorded = { bookings: 0, claims: 0 };

  // The job lock first, so that a claim or booking being replaced cannot be read stale; then the
  // one booking and the one live claim the job stands on (change and offer holds are not it).
  await lockJob(scope, input.jobId);
  const booking = await loadJobBooking(scope, input.jobId);
  if (booking && !booking.earlyStartRequest) {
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

  const claim = await liveClaimOf(scope, input.jobId);
  if (claim && !claim.earlyStartRequest) {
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
