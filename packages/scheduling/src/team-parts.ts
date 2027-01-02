/**
 * A team day's second part in the partner's diary (HAO-876). The lead holds the job's one booking; the
 * partner's part is the row in `job_parts`, which the resolver counts in the partner's diary only while
 * that booking stands (`heldTeamParts` in ./resolver). So a released, lapsed or cancelled booking frees
 * the partner with nothing else written, and a new hold of the job moves the one row.
 */
import { type Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { daysFor, SlotUnavailableError } from './bookings';
import { MULTI_DAY_SLACK_DAYS } from './capacity';
import { lockDiary } from './diary-lock';
import { capacityOverDays } from './resolver';
import { SLOT_CAPACITY_MIN, type SlotType } from './slot-times';

const { jobParts } = schema;

/** Each part of a team day is one day's work or less, the lead's as well as the partner's: they share that one day. */
export const TEAM_PART_MINUTES_MAX = SLOT_CAPACITY_MIN.full_day;

/**
 * The part of the day a partner's minutes take, given the part the lead's visit takes: more than a
 * half day is the whole day, and a half day or less keeps the lead's morning or afternoon (a whole
 * day for the lead gives the partner the morning).
 */
export function partnerSlot(leadSlot: SlotType, minutes: number): SlotType {
  if (leadSlot === 'evening') return leadSlot;
  if (minutes > SLOT_CAPACITY_MIN.am) return 'full_day';
  return leadSlot === 'full_day' ? 'am' : leadSlot;
}

/**
 * Whether one handyman's diary can take `minutes` in `slot` on `day` alone, now: a part of a team day
 * never runs into a second day, since the other part is on that day only.
 */
export async function partFits(
  scope: BusinessScope,
  input: {
    partyId: string;
    day: string;
    slot: SlotType;
    minutes: number;
    /** The lead's booking this part goes with, whose own place and part are not counted against it. */
    ignoreBookingId?: string;
  },
  now: Date,
): Promise<boolean> {
  if (input.minutes > TEAM_PART_MINUTES_MAX) return false;
  const capacities = await capacityOverDays(
    scope,
    {
      contractorPartyId: input.partyId,
      from: input.day,
      ...(input.ignoreBookingId ? { ignoreBookingId: input.ignoreBookingId } : {}),
      days: 1 + MULTI_DAY_SLACK_DAYS,
    },
    now,
  );
  return daysFor(capacities, input.slot, input.minutes)?.length === 1;
}

/**
 * Whether the lead has no work of any kind on `day`, apart from the booking being replaced: a team day
 * is sold only on a day the lead starts fresh, which is the day whose route band the quote priced.
 */
export async function leadDayEmpty(
  scope: BusinessScope,
  input: { leadPartyId: string; day: string; ignoreBookingId?: string },
  now: Date,
): Promise<boolean> {
  const [capacity] = await capacityOverDays(
    scope,
    {
      contractorPartyId: input.leadPartyId,
      from: input.day,
      days: 1,
      ...(input.ignoreBookingId ? { ignoreBookingId: input.ignoreBookingId } : {}),
    },
    now,
  );
  return !!capacity?.offered && (capacity.bookedMinutes ?? 0) === 0;
}

/** The team part placed with a booking, or null: a booking with one is the lead's share of the job, not all of it. */
export async function teamPartOf(scope: BusinessScope, bookingId: string) {
  const [part] = await scope.tx
    .select()
    .from(jobParts)
    .where(and(eq(jobParts.businessId, scope.businessId), eq(jobParts.bookingId, bookingId)));
  return part ?? null;
}

export interface TeamPart {
  jobId: string;
  /** The lead's booking (held or confirmed) this part goes with. */
  bookingId: string;
  leadPartyId: string;
  partnerPartyId: string;
  /** The lead's first day, on which the partner works. */
  day: string;
  leadSlot: SlotType;
  minutes: number;
  lineIds: string[];
  by: Actor;
}

/**
 * Put the partner's part in his diary, or move the job's one row to this one. Refused with
 * `SlotUnavailableError` when his diary cannot take it that day. Call it in the transaction that
 * holds the lead's booking, so a refusal leaves neither.
 */
export async function placeTeamPart(scope: BusinessScope, input: TeamPart, now: Date): Promise<string> {
  await lockDiary(scope, input.partnerPartyId);
  const slot = partnerSlot(input.leadSlot, input.minutes);
  const part = { partyId: input.partnerPartyId, day: input.day, slot, minutes: input.minutes };
  if (!(await partFits(scope, { ...part, ignoreBookingId: input.bookingId }, now)))
    throw new SlotUnavailableError(input.day, slot);
  const [standing] = await scope.tx
    .select()
    .from(jobParts)
    .where(and(eq(jobParts.businessId, scope.businessId), eq(jobParts.jobId, input.jobId)));
  const id = standing?.id ?? crypto.randomUUID();
  const values = {
    bookingId: input.bookingId,
    leadPartyId: input.leadPartyId,
    partnerPartyId: input.partnerPartyId,
    day: input.day,
    slot,
    minutes: input.minutes,
    lineIds: input.lineIds,
  };
  // The same part asked again, as a hold kept for longer does, changes nothing and records nothing.
  if (
    standing &&
    standing.bookingId === values.bookingId &&
    standing.leadPartyId === values.leadPartyId &&
    standing.partnerPartyId === values.partnerPartyId &&
    standing.day === values.day &&
    standing.slot === values.slot &&
    standing.minutes === values.minutes &&
    standing.lineIds.join() === values.lineIds.join()
  )
    return id;
  if (standing)
    await scope.tx
      .update(jobParts)
      .set({ ...values, updatedAt: now })
      .where(and(eq(jobParts.businessId, scope.businessId), eq(jobParts.id, id)));
  else
    await scope.tx
      .insert(jobParts)
      .values({ id, businessId: scope.businessId, jobId: input.jobId, ...values, updatedAt: now });
  await appendEvent(scope, {
    type: 'job.part_placed',
    actor: input.by,
    subjectId: id,
    payload: {
      leadPartyId: input.leadPartyId,
      partnerPartyId: input.partnerPartyId,
      day: input.day,
      slot,
      minutes: input.minutes,
      lines: input.lineIds.length,
    },
    idempotencyKey: `job.part_placed:${id}:${now.toISOString()}`,
    occurredAt: now,
    jobId: input.jobId,
    partyId: input.partnerPartyId,
  });
  return id;
}
