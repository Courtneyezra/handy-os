/**
 * A notice to a handyman: an offer, a quote ready for him, a change to a job he holds, a
 * customer booking and paying for one, or a customer's message waiting for him in the app (her
 * words and her number stay in the app: the notice says only that there is one).
 *
 * `open_days` is the one notice about a job that is not his yet: it fits him, he has opened no
 * working days, and the offer is held unsent until he does. It links to his working days, not the
 * job, and is sent only while that hold stands.
 *
 * It leaves through the one outbound gate. Channel and approved-template configuration are owned
 * by docs/deploy.md. The words are a lead, the job's title, the area, and a link into his app. Never
 * the customer's price, the door, or the full postcode: those stay off the message until the job
 * is booked, and this notice does not wait for that.
 *
 * The public origin is the setting `app.public_origin` (an https origin, no path). Without it the
 * link is the path alone.
 */
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { and, eq, isNull } from 'drizzle-orm';
import { hasPendingQuoteInput, raiseMessageUnsent } from '@handy-os/desk';
import { sendMessage, type GateDeps, type SendResult } from './gate';

export const HANDYMAN_NOTICE_TEMPLATE = 'handy_handyman_notice';

const PUBLIC_ORIGIN = 'app.public_origin';
const ORIGIN = /^https:\/\/[^\s/]+$/;
/** A full UK postcode. The outward half alone (NG1) is the area, and is allowed. */
const FULL_POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i;
const PRICE = /£|\bprice\b/i;

const LEADS = {
  // The business's offer clock (`matching.offer_timeout_minutes`, thirty by default) replaces the 30.
  offer: 'A job has been offered to you. Please answer within 30 minutes.',
  quote_to_approve: 'A quote is ready for you to approve.',
  job_change: 'A job of yours has changed.',
  date_change: 'Your customer has changed the date.',
  booked: 'A customer has booked your job.',
  customer_message: 'Your customer has sent you a message. Read and reply in the app.',
  office_took_call: 'The office took a call from your customer. Read what was said in the app.',
  open_days: 'A job is waiting for you. Open your working days to see it.',
} as const;

/** His working days screen. */
const DAYS_PAGE = '/days';

const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});
const SLOT_WORDS = { am: 'morning', pm: 'afternoon', full_day: 'full day' } as const;

/** A booked day as he reads it: "Wednesday 14 October". The day is a date, not a moment, so no zone moves it. */
const dayWords = (day: string): string => DAY.format(new Date(`${day}T12:00:00Z`)).replace(',', '');

/** A booking as words: "Wednesday 14 October, full day", or its first and last day when it takes several. */
function bookingWords(days: readonly string[], slot: keyof typeof SLOT_WORDS): string {
  const [first, last] = [days[0]!, days.at(-1)!];
  return days.length > 1
    ? `${dayWords(first)} to ${dayWords(last)}, ${SLOT_WORDS[slot]}`
    : `${dayWords(first)}, ${SLOT_WORDS[slot]}`;
}

export type HandymanNoticeKind = keyof typeof LEADS;

/** "45 minutes", "1 hour", "1 hour 30 minutes": how long he has, as he would say it. */
export function answerWords(minutes: number): string {
  const whole = Math.max(1, Math.round(minutes));
  const hours = Math.floor(whole / 60);
  const rest = whole % 60;
  const part = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  if (!hours) return part(rest, 'minute');
  return rest ? `${part(hours, 'hour')} ${part(rest, 'minute')}` : part(hours, 'hour');
}

export interface HandymanNotice {
  quoteVersionId?: string;
  jobId: string;
  contractorPartyId: string;
  kind: HandymanNoticeKind;
  /** For an offer: the business's offer timeout in working minutes. Thirty when not given. */
  answerWithinMinutes?: number;
  /** The same for the same notice however often it is retried. */
  idempotencyKey: string;
}

/** True when the words carry neither a price nor a full postcode. */
export function isSafeHandymanNotice(text: string): boolean {
  return !PRICE.test(text) && !FULL_POSTCODE.test(text);
}

export type NoticeResult =
  | SendResult
  | { outcome: 'skipped'; reason: 'no_job' | 'unsafe_notice' | 'providers_unconfigured' | 'obsolete_quote' };

/** Visible assistance for Ben; no new wire path or automatic customer/handyman chase. */
export const holdHandymanNotice = (
  db: Database,
  context: BusinessContext,
  notice: HandymanNotice,
  reason: string,
  now?: () => Date,
) =>
  withBusiness(db, context, (scope) =>
    raiseMessageUnsent(scope, {
      jobId: notice.jobId,
      key: notice.idempotencyKey,
      refusal: `handyman_notice_${reason}`,
      by: systemActor('handyman_notice'),
      ...(now ? { at: now() } : {}),
    }),
  );

const { jobs, objectives, properties, settings } = schema;

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

async function factsOf(scope: BusinessScope, jobId: string) {
  const [row] = await scope.tx
    .select({ title: objectives.title, address: properties.address, postcode: properties.postcode })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!row) return null;
  const address = row.address && typeof row.address === 'object' ? row.address : {};
  const town = text('town' in address ? address.town : null);
  const outward = text(row.postcode)?.split(/\s+/)[0] ?? null;
  const areaPart = outward && !FULL_POSTCODE.test(outward) ? outward : null;
  const area = [town, areaPart].filter(Boolean).join(' ') || 'your area';
  return { title: text(row.title) ?? '', area };
}

/** The app's public origin (`app.public_origin`), or null when it is not set to an https origin. */
export async function originOf(scope: BusinessScope): Promise<string | null> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, PUBLIC_ORIGIN)));
  return typeof row?.value === 'string' && ORIGIN.test(row.value) ? row.value : null;
}

/** A link to a page of his app: the public origin and the path, or the path alone without one. */
export async function appLink(scope: BusinessScope, path: string): Promise<string> {
  return `${(await originOf(scope)) ?? ''}${path}`;
}

/**
 * Tell the handyman. The read happens first; the send is the gate's own transaction, so this is
 * never nested inside a caller's `withBusiness`. A refusal or a missing job does not throw.
 */
export async function notifyHandyman(
  db: Database,
  context: BusinessContext,
  notice: HandymanNotice,
  deps: Omit<GateDeps, 'providers'> & { providers: GateDeps['providers'] | null },
): Promise<NoticeResult> {
  const prepared = await withBusiness(db, context, async (scope) => {
    const facts = await factsOf(scope, notice.jobId);
    if (!facts) return { skip: 'no_job' as const };
    if (notice.kind === 'open_days') {
      // Only while the job is still held for his days: once it is sent or has moved on, say nothing.
      const [held] = await scope.tx
        .select({ id: schema.offers.id })
        .from(schema.offers)
        .where(
          and(
            eq(schema.offers.businessId, scope.businessId),
            eq(schema.offers.jobId, notice.jobId),
            eq(schema.offers.contractorPartyId, notice.contractorPartyId),
            eq(schema.offers.awaitingDays, true),
            isNull(schema.offers.response),
          ),
        );
      if (!held) return { skip: 'no_job' as const };
    } else if (notice.kind !== 'offer') {
      const [lead] = await scope.tx
        .select({ id: schema.assignments.id })
        .from(schema.assignments)
        .where(
          and(
            eq(schema.assignments.businessId, scope.businessId),
            eq(schema.assignments.jobId, notice.jobId),
            eq(schema.assignments.contractorPartyId, notice.contractorPartyId),
            eq(schema.assignments.role, 'lead'),
            isNull(schema.assignments.releasedAt),
          ),
        );
      if (!lead) return { skip: 'no_job' as const };
    }
    const origin = await originOf(scope);
    const page =
      notice.kind === 'open_days'
        ? DAYS_PAGE
        : notice.kind === 'customer_message' || notice.kind === 'office_took_call'
          ? `/jobs/${notice.jobId}/messages`
          : `/jobs/${notice.jobId}`;
    const link = `${origin ?? ''}${page}`;
    let lead: string = LEADS[notice.kind];
    if (notice.kind === 'offer' && notice.answerWithinMinutes)
      lead = `A job has been offered to you. Please answer within ${answerWords(notice.answerWithinMinutes)}.`;
    if (notice.kind === 'date_change' || notice.kind === 'booked') {
      const [booking] = await scope.tx
        .select({ days: schema.bookings.days, slot: schema.bookings.slot })
        .from(schema.bookings)
        .where(
          and(
            eq(schema.bookings.businessId, scope.businessId),
            eq(schema.bookings.jobId, notice.jobId),
            eq(schema.bookings.contractorPartyId, notice.contractorPartyId),
            eq(schema.bookings.status, 'confirmed'),
          ),
        );
      if (!booking) return { skip: 'no_job' as const };
      lead =
        notice.kind === 'booked'
          ? `A customer has booked and paid: your job is booked for ${bookingWords(booking.days, booking.slot)}.`
          : `Your job is now booked for ${bookingWords(booking.days, booking.slot)}.`;
    }
    const body = `${lead} ${facts.title ? `${facts.title} in ${facts.area}. ` : `In ${facts.area}. `}${link}`;
    if (!isSafeHandymanNotice(body)) return { skip: 'unsafe_notice' as const };
    return {
      message: {
        sender: 'system.handyman_notice' as const,
        ...(notice.quoteVersionId ? { quoteVersionId: notice.quoteVersionId } : {}),
        approver: systemActor('handyman_notice'),
        toPartyId: notice.contractorPartyId,
        body,
        ...(origin
          ? {
              closedWindowTemplate: {
                id: HANDYMAN_NOTICE_TEMPLATE,
                variables: { '1': lead, '2': facts.title || 'your job', '3': facts.area, '4': link },
              },
            }
          : {}),
        idempotencyKey: notice.idempotencyKey,
        jobId: notice.jobId,
      },
    };
  });
  if ('skip' in prepared && prepared.skip) {
    if (prepared.skip === 'unsafe_notice')
      await holdHandymanNotice(db, context, notice, prepared.skip, deps.now);
    return { outcome: 'skipped', reason: prepared.skip };
  }
  if (!('message' in prepared)) return { outcome: 'skipped', reason: 'no_job' };
  if (!deps.providers) {
    await holdHandymanNotice(db, context, notice, 'providers_unconfigured', deps.now);
    return { outcome: 'skipped', reason: 'providers_unconfigured' };
  }
  const assertCurrent = async (scope: BusinessScope) => {
    await deps.assertCurrent?.(scope);
    if (notice.kind !== 'quote_to_approve' || !notice.quoteVersionId) return;
    const [current] = await scope.tx
      .select({ id: schema.quoteVersions.id })
      .from(schema.quoteVersions)
      .innerJoin(
        schema.quotes,
        and(
          eq(schema.quotes.businessId, schema.quoteVersions.businessId),
          eq(schema.quotes.id, schema.quoteVersions.quoteId),
        ),
      )
      .innerJoin(jobs, and(eq(jobs.businessId, schema.quotes.businessId), eq(jobs.id, schema.quotes.jobId)))
      .where(
        and(
          eq(jobs.businessId, scope.businessId),
          eq(jobs.id, notice.jobId),
          eq(schema.quoteVersions.id, notice.quoteVersionId),
          eq(schema.quoteVersions.status, 'draft'),
          eq(schema.quoteVersions.scopeVersion, jobs.scopeVersion),
        ),
      )
      .for('no key update', { of: jobs });
    if (!current || (await hasPendingQuoteInput(scope, notice.jobId, notice.quoteVersionId))) {
      const error = new Error('the quote notice describes an obsolete scope or version');
      error.name = 'ObsoleteHandymanQuoteError';
      throw error;
    }
  };
  let result: SendResult;
  try {
    result = await sendMessage(db, context, prepared.message, {
      ...deps,
      providers: deps.providers,
      ...((notice.kind === 'quote_to_approve' && notice.quoteVersionId) || deps.assertCurrent
        ? { assertCurrent }
        : {}),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'ObsoleteHandymanQuoteError')
      return { outcome: 'skipped', reason: 'obsolete_quote' };
    throw error;
  }
  if (result.outcome === 'refused' || result.outcome === 'pending')
    await holdHandymanNotice(
      db,
      context,
      notice,
      result.outcome === 'refused' ? result.reason : 'pending',
      deps.now,
    );
  return result;
}
