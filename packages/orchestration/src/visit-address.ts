/**
 * Address after payment (the founder's decision of 23 Nov 2026): the customer books and pays with
 * what scoping holds (name, contact, postcode), and gives the full address straight after, on her
 * paid link. Until it is on record no handyman goes:
 *
 *   - a paid job up on the Feed cannot be claimed (`claimJob` refuses `awaiting_address`), and its
 *     handymen are not alerted to it yet (`afterOpened` waits);
 *   - a booking she paid for on a handyman's day is kept in his diary, but he is not told he is
 *     booked (`handyman.notify` `booked`) until the address is in;
 *   - he cannot set off (`reportProgress` refuses without a full address).
 *
 * She is reminded through the one gate an hour after booking and the next morning
 * (`visit_address.remind`), and Ben gets a card (`address_missing`) if it is still missing at the
 * cut-off: 24 hours before the booked day, or 24 hours after booking when there is no day yet.
 * When she gives it (`addressGiven`), the card clears and whatever was waiting goes.
 */
import { isUuid, systemActor } from '@handy-os/contracts';
import { enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { raiseAddressMissing, resolveException, serviceAddressOf } from '@handy-os/desk';
import { exceptionKey } from '@handy-os/contracts';
import { loadJobBooking, ukDay, addDays } from '@handy-os/scheduling';
import { and, eq, isNull } from 'drizzle-orm';
import { ukWallToUtc } from './day';
import { releaseClaimAfterAddress, restartHandBack } from './picks';

const VISIT_ADDRESS = systemActor('visit-address');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The first reminder, after booking. */
export const ADDRESS_REMINDER_SOON_MINUTES = 60;
/** The second reminder: the next morning at this time, UK, at least this long after booking. */
export const ADDRESS_REMINDER_MORNING_MINUTE_OF_DAY = 9 * 60;
const MORNING_AT_LEAST = 4 * HOUR;
/** Ben's card: this long before the booked day starts (08:00 UK), or after booking with no day. */
export const ADDRESS_CUTOFF_HOURS = 24;
/** The card never comes sooner than this after booking: she has a chance to give it first. */
const CUTOFF_AT_LEAST = 2 * HOUR;
const DAY_STARTS_MINUTE = 8 * 60;

/** Stages in which a paid job is still waiting to be done, and so still waiting for its address. */
const WAITING_STAGES: readonly string[] = ['accepted', 'scheduled'];

/** Whether the job is paid for, still to be done, and has no full address on record. */
export async function awaitingAddress(scope: BusinessScope, jobId: string): Promise<boolean> {
  if (!isUuid(jobId)) return false;
  const [job] = await scope.tx
    .select({ stage: schema.jobs.stage })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  if (!job || !WAITING_STAGES.includes(job.stage)) return false;
  return !(await serviceAddressOf(scope, jobId));
}

/** The next morning's reminder: 09:00 UK the next day, or the day after if that is too soon. */
export function morningReminderAt(now: Date): Date {
  let day = addDays(ukDay(now), 1);
  let at = ukWallToUtc(day, ADDRESS_REMINDER_MORNING_MINUTE_OF_DAY);
  if (at.getTime() - now.getTime() < MORNING_AT_LEAST) {
    day = addDays(day, 1);
    at = ukWallToUtc(day, ADDRESS_REMINDER_MORNING_MINUTE_OF_DAY);
  }
  return at;
}

/** When Ben is told: 24 hours before the booked day starts, or 24 hours after booking with no day. */
export function addressCutoffAt(firstDay: string | null, now: Date): Date {
  const due = firstDay
    ? new Date(ukWallToUtc(firstDay, DAY_STARTS_MINUTE).getTime() - ADDRESS_CUTOFF_HOURS * HOUR)
    : new Date(now.getTime() + ADDRESS_CUTOFF_HOURS * HOUR);
  return new Date(Math.max(due.getTime(), now.getTime() + CUTOFF_AT_LEAST));
}

/**
 * The job was just paid for. If its full address is not on record, her reminders and Ben's cut-off
 * go on the clock. Run twice, it queues once. True when the job is waiting for its address.
 */
export async function startAddressWait(scope: BusinessScope, jobId: string, now: Date): Promise<boolean> {
  if (await serviceAddressOf(scope, jobId)) return false;
  const booking = await loadJobBooking(scope, jobId);
  const firstDay = booking?.status === 'confirmed' ? booking.firstDay : null;
  await enqueueJob(
    scope,
    {
      type: 'visit_address.remind',
      payload: { jobId, round: 'soon' },
      dedupeKey: `visit_address.remind:soon:${jobId}`,
      runAt: new Date(now.getTime() + ADDRESS_REMINDER_SOON_MINUTES * MINUTE),
    },
    now,
  );
  const cutoff = addressCutoffAt(firstDay, now);
  const morning = morningReminderAt(now);
  // A morning after Ben has been told is no reminder: he is talking to her by then.
  if (morning < cutoff)
    await enqueueJob(
      scope,
      {
        type: 'visit_address.remind',
        payload: { jobId, round: 'morning' },
        dedupeKey: `visit_address.remind:morning:${jobId}`,
        runAt: morning,
      },
      now,
    );
  await enqueueJob(
    scope,
    {
      type: 'visit_address.cutoff',
      payload: { jobId },
      dedupeKey: `visit_address.cutoff:${jobId}`,
      runAt: cutoff,
    },
    now,
  );
  return true;
}

/** The cut-off: still no address, so Ben gets the card. Nothing once it is on record. */
export async function alertAddressMissing(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<'raised' | 'skipped'> {
  if (!(await awaitingAddress(scope, jobId))) return 'skipped';
  await raiseAddressMissing(scope, { jobId, by: VISIT_ADDRESS, at: now });
  return 'raised';
}

/**
 * She gave the address: Ben's card clears, the Feed's handymen are alerted to a paid job waiting to
 * be claimed, and a handyman booked on her day is told he is booked. Safe to run again.
 */
export async function addressGiven(scope: BusinessScope, jobId: string, now: Date): Promise<void> {
  if (!(await serviceAddressOf(scope, jobId))) return;
  await resolveException(scope, {
    key: exceptionKey.addressMissing(jobId),
    resolution: 'cleared',
    by: VISIT_ADDRESS,
    at: now,
  });
  await releaseClaimAfterAddress(scope, jobId, now);
  const booking = await loadJobBooking(scope, jobId);
  if (booking?.status !== 'confirmed') return;
  const [lead] = await scope.tx
    .select({ partyId: schema.assignments.contractorPartyId })
    .from(schema.assignments)
    .where(
      and(
        eq(schema.assignments.businessId, scope.businessId),
        eq(schema.assignments.jobId, jobId),
        eq(schema.assignments.role, 'lead'),
        isNull(schema.assignments.releasedAt),
      ),
    );
  if (!lead || lead.partyId !== booking.contractorPartyId) return;
  // The same key as the payment's own notice: if he was told then, he is not told twice.
  const { enqueued } = await enqueueJob(
    scope,
    {
      type: 'handyman.notify',
      payload: { jobId, contractorPartyId: booking.contractorPartyId, kind: 'booked', subjectId: booking.id },
      dedupeKey: `handyman.booked:${booking.id}`,
    },
    now,
  );
  // Told only now: his hour to hand a paid day back starts now.
  if (enqueued) await restartHandBack(scope, jobId, now);
}
