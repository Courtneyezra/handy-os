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
import { HANDYMAN_NOTICE_REFUSAL, systemActor, type HandymanNotifyKind } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';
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
  // She did not reach him (he did not take it, or was on another call): the call back is his.
  customer_rang: 'Your customer rang and could not reach you. Ring them back from the app.',
  open_days: 'A job is waiting for you. Open your working days to see it.',
  // The handyman-first nudges (the founder's decision of 18 Nov 2026): the problem is his for two working hours before Ben has it.
  message_waiting: 'Your customer is still waiting for your reply. Read and reply in the app.',
  quote_waiting: 'Your customer is still waiting for your quote. Please review it in the app.',
  review_waiting: 'A job you accepted is still waiting for you to review its quote in the app.',
  // The failures replace this with what is missing (`completionWords`).
  completion_returned: 'Your job could not be signed off yet. See what is missing in the app.',
  message_filed:
    'Your customer has sent you a message. They have two jobs with you, so it is on the newest one. Read and reply in the app.',
  day_move_sent:
    'We have sent your customer a link to choose another day for this job. You will be told the day.',
  extra_visit_booked:
    'Your customer accepted the extra work. It is booked as a later visit: see the day in the app.',
  // A complaint about the work he did (the founder, 26 Nov 2026): it is his to deal with, and her
  // words are on the job's thread in the app, never in this notice.
  complaint:
    "Your customer is not happy with the work on this job. We've told them you'll be in touch. Read what they said and reply in the app.",
} as const satisfies Record<HandymanNotifyKind | 'offer', string>;

/** Each completion failure he can put right, as he would read it. */
const COMPLETION_WORDS: Record<string, string> = {
  photo_finished: 'a photo of the finished work',
  leftover: 'the leftover materials report',
  handyman_sign_off: 'your sign-off',
};

/** "a before photo for Fix the tap, the leftover materials report": what his completion is missing. */
export function completionWords(failures: readonly string[], titles: ReadonlyMap<string, string>): string {
  const words = failures.map((failure) => {
    const [code, taskId] = failure.split(':');
    if ((code === 'photo_before' || code === 'photo_after') && taskId) {
      const title = titles.get(taskId);
      const phase = code === 'photo_before' ? 'a before photo' : 'an after photo';
      return title ? `${phase} for ${title}` : phase;
    }
    return COMPLETION_WORDS[failure] ?? null;
  });
  return [...new Set(words.filter((word): word is string => !!word))].join(', ');
}

/** The completion failures he can put right himself: anything else is the customer's or Ben's. */
export const isHandymanCompletionFailure = (failure: string): boolean =>
  /^photo_(before|after):/.test(failure) || Object.hasOwn(COMPLETION_WORDS, failure);

/** The notices whose link opens the job's messages, not the job. */
const MESSAGE_PAGES: ReadonlySet<HandymanNoticeKind> = new Set([
  'customer_message',
  'office_took_call',
  'message_waiting',
  'message_filed',
  'complaint',
]);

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
export function bookingWords(days: readonly string[], slot: keyof typeof SLOT_WORDS): string {
  const [first, last] = [days[0]!, days.at(-1)!];
  return days.length > 1
    ? `${dayWords(first)} to ${dayWords(last)}, ${SLOT_WORDS[slot]}`
    : `${dayWords(first)}, ${SLOT_WORDS[slot]}`;
}

const UK_MOMENT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** "11:00 on Wednesday 7 October", by the UK clock. The day is always named: an hour can cross midnight. */
function handBackWords(until: Date): string {
  const part = Object.fromEntries(UK_MOMENT.formatToParts(until).map((p) => [p.type, p.value]));
  return `${part.hour}:${part.minute} on ${part.weekday} ${part.day} ${part.month}`;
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
      refusal: `${HANDYMAN_NOTICE_REFUSAL}${reason}`,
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

/** What his completion still needs, in words, or null when it records nothing he can put right. */
async function completionMissing(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [completion] = await scope.tx
    .select({ failures: schema.jobCompletions.validationFailures })
    .from(schema.jobCompletions)
    .where(
      and(eq(schema.jobCompletions.businessId, scope.businessId), eq(schema.jobCompletions.jobId, jobId)),
    );
  const failures = Array.isArray(completion?.failures)
    ? (completion.failures as unknown[]).filter((f): f is string => typeof f === 'string')
    : [];
  const tasks = await scope.tx
    .select({ id: schema.tasks.id, title: schema.tasks.title })
    .from(schema.tasks)
    .where(and(eq(schema.tasks.businessId, scope.businessId), eq(schema.tasks.jobId, jobId)));
  return completionWords(failures, new Map(tasks.map((task) => [task.id, task.title]))) || null;
}

/** Until when he may hand back a job a payment booked him: null for any other job, or once passed. */
async function openHandBack(
  scope: BusinessScope,
  notice: Pick<HandymanNotice, 'jobId' | 'contractorPartyId'>,
  now: Date,
): Promise<Date | null> {
  const [claim] = await scope.tx
    .select({ until: schema.jobClaims.handBackUntil })
    .from(schema.jobClaims)
    .where(
      and(
        eq(schema.jobClaims.businessId, scope.businessId),
        eq(schema.jobClaims.jobId, notice.jobId),
        eq(schema.jobClaims.contractorPartyId, notice.contractorPartyId),
        eq(schema.jobClaims.status, 'claimed'),
      ),
    );
  return claim?.until && claim.until > now ? claim.until : null;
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
        : MESSAGE_PAGES.has(notice.kind)
          ? `/jobs/${notice.jobId}/messages`
          : `/jobs/${notice.jobId}`;
    const link = `${origin ?? ''}${page}`;
    let lead: string = LEADS[notice.kind];
    if (notice.kind === 'offer' && notice.answerWithinMinutes)
      lead = `A job has been offered to you. Please answer within ${answerWords(notice.answerWithinMinutes)}.`;
    if (notice.kind === 'completion_returned') {
      const missing = await completionMissing(scope, notice.jobId);
      if (missing)
        lead = `Your job could not be signed off yet. Still needed: ${missing}. Add it in the app.`;
    }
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
      if (notice.kind === 'booked') {
        const until = await openHandBack(scope, notice, (deps.now ?? (() => new Date()))());
        if (until) lead += ` Cannot do it? Hand it back in the app by ${handBackWords(until)}.`;
      }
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
          inArray(schema.quoteVersions.status, ['draft', 'revision']),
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
