/**
 * The full address of a job paid with only a postcode. The booked page asks for it first; the payment
 * queues two clocks for when that is not enough:
 *
 *   booking.address_ask    one message with her booking link, `SERVICE_ADDRESS_ASK_AFTER_MS` after
 *                          paying, held to contact hours, through the one gate
 *   booking.address_check  Ben's card (`held`, `address_missing`) at the start of contact hours the
 *                          day before the visit, or at once on Priority
 *
 * Both read the job when they fall due and do nothing once the address is saved or the job has ended.
 * Setting off and the final invoice refuse without the address whatever happens here.
 */
import {
  customerInputSequence,
  ENDED_JOB_STAGES,
  originOf,
  sendInSlots,
  slotKey,
  type GateDeps,
} from '@handy-os/comms';
import {
  exceptionKey,
  greetingFirstName,
  quoteLinkPath,
  queueMaxAttempts,
  systemActor,
  type QueueJobPayload,
} from '@handy-os/contracts';
import {
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { clearAddressCards, openException, raiseAddressMissing, serviceAddressOf } from '@handy-os/desk';
import { findQuoteLinkForJob } from '@handy-os/quoting';
import {
  addDays,
  addWorkingMinutes,
  CONTACT_HOURS,
  isWithinClock,
  loadJobBooking,
  sendJobAsk,
  ukDay,
  ukInstant,
} from '@handy-os/scheduling';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { liveClaimOf, lockJob } from './picks';

const BY = systemActor('service_address');
const HOUR_MS = 60 * 60_000;
/**
 * How many keyed tries the message can take: one for each try of its job, then one for each try of
 * the job that a try past the end of contact hours hands it to. That job goes on from the keys
 * already used, and the try that hands it on uses none.
 */
const SEND_SLOTS = 2 * queueMaxAttempts('booking.address_ask') - 1;

const ended = (stage: string) => (ENDED_JOB_STAGES as readonly string[]).includes(stage);

export type AddressAskOutcome = 'sent' | 'refused' | 'not_needed' | 'deferred' | 'retry' | 'exhausted';

export async function runAddressAsk(
  db: Database,
  context: BusinessContext,
  work: QueueJobPayload<'booking.address_ask'>,
  deps: { gate: GateDeps | null; webBaseUrl?: string; now: Date },
): Promise<AddressAskOutcome> {
  const { now } = deps;
  if (!isWithinClock(now, CONTACT_HOURS)) {
    const runAt = addWorkingMinutes(now, 0, CONTACT_HOURS);
    await withBusiness(db, context, (scope) =>
      enqueueJob(
        scope,
        {
          type: 'booking.address_ask',
          payload: work,
          dedupeKey: `booking.address_ask:${work.checkoutId}:${runAt.toISOString()}`,
          runAt,
        },
        now,
      ),
    );
    return 'deferred';
  }
  const message = await withBusiness(db, context, (scope) => askWords(scope, work.jobId, deps.webBaseUrl));
  if (!message) return 'not_needed';
  const { gate } = deps;
  if (!gate) throw new Error("the address message's transport is not configured");
  return sendInSlots(SEND_SLOTS, (slot) =>
    sendJobAsk(
      db,
      context,
      { ...message, idempotencyKey: slotKey(`booking.address_ask:${work.checkoutId}`, slot) },
      undefined,
      gate,
    ),
  );
}

async function askWords(scope: BusinessScope, jobId: string, webBaseUrl?: string) {
  const [job] = await scope.tx
    .select({ stage: schema.jobs.stage, customerPartyId: schema.jobs.customerPartyId })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  if (!job || ended(job.stage) || (await serviceAddressOf(scope, jobId))) return null;
  const link = await findQuoteLinkForJob(scope, jobId);
  const origin = webBaseUrl?.replace(/\/+$/, '') || (await originOf(scope));
  // No link to give her: Ben's card still comes.
  if (!link || !origin) return null;
  const [customer] = await scope.tx
    .select({ name: schema.parties.displayName, erasedAt: schema.parties.erasedAt })
    .from(schema.parties)
    .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, job.customerPartyId)));
  const first = (customer && !customer.erasedAt && greetingFirstName(customer.name)) || 'there';
  return {
    toPartyId: job.customerPartyId,
    jobId,
    preparedThrough: await customerInputSequence(scope, job.customerPartyId),
    body: addressAskWords(first, `${origin}${quoteLinkPath(link.token)}`),
  };
}

export const addressAskWords = (firstName: string, url: string): string =>
  `Hi ${firstName}, thanks for booking. We still need the full address of your job. Please add it here: ${url}`;

export type AddressCheckOutcome = 'saved_or_ended' | 'waiting' | 'raised' | 'watching' | 'closed';

export async function runAddressCheck(
  db: Database,
  context: BusinessContext,
  work: QueueJobPayload<'booking.address_check'>,
  now: Date,
): Promise<AddressCheckOutcome> {
  return withBusiness(db, context, async (scope) => {
    const job = await lockJob(scope, work.jobId);
    if (!job || ended(job.stage) || (await serviceAddressOf(scope, work.jobId))) {
      await clearAddressCards(scope, { jobId: work.jobId, by: BY, at: now });
      return 'saved_or_ended';
    }
    const again = async (raised: boolean, due: Date | null) => {
      // The next whole hour, so a run delivered twice queues one successor.
      const nextHour = new Date((Math.floor(now.getTime() / HOUR_MS) + 1) * HOUR_MS);
      const runAt = due && due < nextHour ? due : nextHour;
      await enqueueJob(
        scope,
        {
          type: 'booking.address_check',
          payload: { jobId: work.jobId, checkoutId: work.checkoutId, ...(raised ? { raised: true } : {}) },
          dedupeKey: `booking.address_check:${work.checkoutId}:${runAt.toISOString()}`,
          runAt,
        },
        now,
      );
    };
    if (work.raised) {
      if (!(await openException(scope, exceptionKey.addressMissing(work.jobId)))) return 'closed';
      await again(true, null);
      return 'watching';
    }
    const due = await cardDue(scope, work.jobId, work.checkoutId, now);
    if (due && due <= now) {
      await raiseAddressMissing(scope, { jobId: work.jobId, by: BY, at: now });
      await again(true, null);
      return 'raised';
    }
    await again(false, due);
    return 'waiting';
  });
}

/** When Ben should have the card, read from the visit as it stands now. Null while it has no day. */
async function cardDue(
  scope: BusinessScope,
  jobId: string,
  checkoutId: string,
  now: Date,
): Promise<Date | null> {
  const claim = await liveClaimOf(scope, jobId);
  const booking = await loadJobBooking(scope, jobId);
  if (
    claim?.priorityThrough ||
    // Only an older page's tick (version 1) says Priority; the later yes comes after paying, to any way.
    claim?.earlyStartRequest?.version === 1 ||
    booking?.earlyStartRequest?.version === 1 ||
    (await paidAsPriority(scope, jobId, checkoutId))
  )
    return now;
  const today = ukDay(now);
  const booked =
    booking?.status === 'confirmed' ? [...booking.days].sort().find((day) => day >= today) : undefined;
  const day = booked ?? claim?.day;
  return day ? ukInstant(addDays(day, -1), `0${CONTACT_HOURS.startHour}:00`) : null;
}

/**
 * Whether the checkout that was paid was opened as Priority (Today is sold as Priority too), as the
 * page's `way_chosen` record kept it. A held Priority booking asks for the address at once, though
 * checkout no longer records an early-start request to say so.
 */
async function paidAsPriority(scope: BusinessScope, jobId: string, checkoutId: string): Promise<boolean> {
  const [chosen] = await scope.tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'quote_page.interaction'),
        eq(schema.events.subjectTable, 'quote_versions'),
        // Only this job's versions, by the subject index, never the business's whole record of the page.
        inArray(
          schema.events.subjectId,
          scope.tx
            .select({ id: schema.quoteVersions.id })
            .from(schema.quoteVersions)
            .innerJoin(
              schema.quotes,
              and(
                eq(schema.quotes.businessId, schema.quoteVersions.businessId),
                eq(schema.quotes.id, schema.quoteVersions.quoteId),
              ),
            )
            .where(and(eq(schema.quotes.businessId, scope.businessId), eq(schema.quotes.jobId, jobId))),
        ),
        sql`${schema.events.payload}->>'name' = 'way_chosen'`,
        sql`${schema.events.payload}->>'way' = 'priority'`,
        sql`${schema.events.payload}->>'checkoutId' = ${checkoutId}`,
      ),
    )
    .limit(1);
  return Boolean(chosen);
}
