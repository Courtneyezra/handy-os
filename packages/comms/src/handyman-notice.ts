/**
 * A notice to a handyman: an offer, a change to a job he holds, a customer booking and paying for
 * one, what became of an earlier time he offered a customer, or a customer's message waiting for him
 * in the app (her words and her number stay in the app: the notice says only that there is one).
 *
 * Four kinds of notice may be about a job that is not his. `open_days`: it fits him, he has opened no
 * working days, and the offer is held unsent until he does; it links to his working days, not the
 * job, and is sent only while that hold stands. `gap_kept` and `gap_unsent`: he offered its customer
 * an earlier time and it was not taken; they go while that offer is on record, and link to the Feed.
 * `job_cancelled`: the desk cancelled a job he held, which released him from it; it goes to the
 * handyman released by that cancellation, and links to his working days, where the day is free again.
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
import {
  schema,
  uuidOfKey,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { clearMessageUnsent, closedMessageUnsent, raiseMessageUnsent } from '@handy-os/desk';
import { sendMessage, sendResultOf, type GateDeps, type SendResult } from './gate';

export const HANDYMAN_NOTICE_TEMPLATE = 'handy_handyman_notice';

const PUBLIC_ORIGIN = 'app.public_origin';
const ORIGIN = /^https:\/\/[^\s/]+$/;
/** A full UK postcode. The outward half alone (NG1) is the area, and is allowed. */
const FULL_POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i;
const PRICE = /£|\bprice\b/i;

/** Notices that asked a handyman to price a quote. He prices none now: one still queued is never sent. */
const RETIRED = ['quote_to_approve', 'quote_waiting'] as const satisfies readonly HandymanNotifyKind[];
type RetiredKind = (typeof RETIRED)[number];

const LEADS = {
  // The business's offer clock (`matching.offer_timeout_minutes`, thirty by default) replaces the 30.
  offer: 'A job has been offered to you. Please answer within 30 minutes.',
  job_change: 'A job of yours has changed.',
  night_visit: 'An emergency needs making safe tonight and you are on call. Open the app to accept it.',
  date_change: 'Your customer has changed the date.',
  booked: 'A customer has booked your job.',
  customer_message: 'Your customer has sent you a message. Read and reply in the app.',
  office_took_call: 'The office took a call from your customer. Read what was said in the app.',
  // She did not reach him (he did not take it, or was on another call): the call back is his.
  customer_rang: 'Your customer rang and could not reach you. Ring them back from the app.',
  open_days: 'A job is waiting for you. Open your working days to see it.',
  gap_booked: 'Your customer took the earlier time.',
  gap_kept: 'Your customer has not taken the earlier time you offered. Nothing has changed.',
  gap_unsent: 'We could not ask your customer about the earlier time you offered. Nothing has changed.',
  // The handyman-first nudges (the founder's decision of 18 Nov 2026): the problem is his for two working hours before Ben has it.
  message_waiting: 'Your customer is still waiting for your reply. Read and reply in the app.',
  review_waiting: 'A job you accepted is still waiting for you to review its quote in the app.',
  // The failures replace this with what is missing (`completionWords`).
  completion_returned: 'Your job could not be signed off yet. See what is missing in the app.',
  message_filed:
    'Your customer has sent you a message. They have two jobs with you, so it is on the newest one. Read and reply in the app.',
  day_move_sent:
    'We have sent your customer a link to choose another day for this job. You will be told the day.',
  extra_visit_booked:
    'Your customer accepted the extra work. It is booked as a later visit: see the day in the app.',
  work_changed: 'The work on your job changed: see your job sheet.',
  // A complaint about the work he did (the founder, 26 Nov 2026): it is his to deal with, and her
  // words are on the job's thread in the app, never in this notice.
  complaint:
    "Your customer is not happy with the work on this job. We've told them you'll be in touch. Read what they said and reply in the app.",
  // The booked day replaces this when the job had one.
  job_cancelled: 'A job of yours has been cancelled. You do not need to go.',
} as const satisfies Record<Exclude<HandymanNotifyKind, RetiredKind> | 'offer', string>;

// Passed on from the completion check: she wrote on her job page, so her words are on the job and not
// its thread, and nothing has told her he will be in touch.
const COMPLETION_COMPLAINT =
  'Your customer is not happy with the work on this job. Putting it right is free to them. Read what they said on the job in the app.';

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
const FEED_PAGE = '/feed';

/** The notices of an earlier time not taken, which reach a handyman who asked about a job they do not hold. */
const GAP_UNTAKEN: ReadonlySet<HandymanNoticeKind> = new Set(['gap_kept', 'gap_unsent']);

const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});
const SLOT_WORDS = { am: 'morning', pm: 'afternoon', full_day: 'full day', evening: 'evening' } as const;

/** A booked day as he reads it: "Wednesday 14 October". The day is a date, not a moment, so no zone moves it. */
export const dayWords = (day: string): string => DAY.format(new Date(`${day}T12:00:00Z`)).replace(',', '');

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
  jobId: string;
  contractorPartyId: string;
  kind: HandymanNoticeKind | RetiredKind;
  /** For an offer: the business's offer timeout in working minutes. Thirty when not given. */
  answerWithinMinutes?: number;
  /** A `complaint` passed on from the completion check. */
  about?: 'completion' | 'check_photos';
  /** The record the notice is about: for a change of work, the extra work whose approval it tells of. */
  subjectId?: string;
  /** The same for the same notice however often it is retried. */
  idempotencyKey: string;
}

/** True when the words carry neither a price nor a full postcode. */
export function isSafeHandymanNotice(text: string): boolean {
  return !PRICE.test(text) && !FULL_POSTCODE.test(text);
}

export type NoticeResult =
  | SendResult
  | {
      outcome: 'skipped';
      reason:
        'no_job' | 'unsafe_notice' | 'pay_unresolved' | 'pay_handled' | 'providers_unconfigured' | 'retired';
    };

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

/** "Your pay goes up by £12.00.": what an approved change did to the pay he agreed, as recorded. */
export function payChangeWords(changePence: number): string | null {
  if (!changePence) return null;
  const amount = `£${(Math.abs(changePence) / 100).toFixed(2)}`;
  return `Your pay for it goes ${changePence > 0 ? 'up' : 'down'} by ${amount}.`;
}

/**
 * The change the pay record made for the one acceptance this notice is about: the extra work's own
 * version, or an option purchase, as the `pay.agreed` events that named it as their cause recorded
 * it, or as its own `pay.acceptance_settled` event (no change, or a change worked out later). Another transition of the same job (a later extra, a checkout) never counts, and a notice sent
 * again says the same words. Null when no recorded result matches this acceptance: that is not proof the figure stayed the same.
 */
export async function recordedPayChange(
  scope: BusinessScope,
  notice: Pick<HandymanNotice, 'jobId' | 'contractorPartyId' | 'subjectId'>,
): Promise<number | null> {
  if (!notice.subjectId) return null;
  const [extra] = await scope.tx
    .select({ versionId: schema.extraWork.quoteVersionId })
    .from(schema.extraWork)
    .where(and(eq(schema.extraWork.businessId, scope.businessId), eq(schema.extraWork.id, notice.subjectId)));
  const cause = extra?.versionId ?? notice.subjectId;
  const [recorded] = await scope.tx
    .select({ change: sql<string | null>`sum((${schema.events.payload}->>'changePence')::integer)` })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        inArray(schema.events.type, ['pay.agreed', 'pay.acceptance_settled']),
        eq(schema.events.jobId, notice.jobId),
        sql`${schema.events.payload}->>'causeId' = ${cause}`,
        sql`${schema.events.payload}->>'contractorPartyId' = ${notice.contractorPartyId}`,
      ),
    );
  return recorded?.change == null ? null : Number(recorded.change);
}

const PAY_CHANGE_WAIT_MS = 30 * 60 * 1000;

/**
 * Where the pay change of the notice's acceptance stands. `settled`: the acceptance's own result is
 * recorded (a change, or that it changed none), or the notice is not of an accepted change at all.
 * `pending`: accepted a short while ago and not recorded yet. `unresolved`: still not recorded after
 * the wait; the notice is held for Ben and tried again, never sent with no figure. `legacy`: an option
 * notice queued before purchases had a stable identity: its acceptance cannot be established, so Ben
 * is told and the notice is not retried. A row on the same version proves none of these.
 */
export async function payChangeState(
  scope: BusinessScope,
  notice: Pick<HandymanNotice, 'jobId' | 'contractorPartyId' | 'subjectId'>,
  now: Date,
): Promise<'settled' | 'pending' | 'unresolved' | 'legacy'> {
  if (!notice.subjectId) return 'settled';
  const [extra] = await scope.tx
    .select({ versionId: schema.extraWork.quoteVersionId })
    .from(schema.extraWork)
    .where(and(eq(schema.extraWork.businessId, scope.businessId), eq(schema.extraWork.id, notice.subjectId)));
  const cause = extra?.versionId ?? notice.subjectId;
  const [recorded] = await scope.tx
    .select({ seq: schema.events.seq })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        inArray(schema.events.type, ['pay.agreed', 'pay.acceptance_settled']),
        eq(schema.events.jobId, notice.jobId),
        sql`${schema.events.payload}->>'causeId' = ${cause}`,
        sql`${schema.events.payload}->>'contractorPartyId' = ${notice.contractorPartyId}`,
      ),
    )
    .limit(1);
  if (recorded) return 'settled';
  let acceptedAt: Date | undefined;
  if (extra) {
    const [accepted] = await scope.tx
      .select({ at: schema.events.recordedAt })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.type, 'quote.version_approved'),
          eq(schema.events.idempotencyKey, `quote.version_accepted:${extra.versionId}`),
        ),
      );
    // Extra work the customer has not accepted changes no pay.
    if (!accepted) return 'settled';
    acceptedAt = accepted.at;
  } else {
    const purchases = await scope.tx
      .select({ key: schema.events.idempotencyKey, at: schema.events.recordedAt })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.type, 'quote.service_options_chosen'),
          eq(schema.events.jobId, notice.jobId),
          sql`${schema.events.idempotencyKey} like 'quote.service_options_chosen:%:%'`,
        ),
      );
    acceptedAt = purchases.find((purchase) => uuidOfKey(purchase.key) === notice.subjectId)?.at;
    if (!acceptedAt) return 'legacy';
  }
  return now.getTime() - acceptedAt.getTime() < PAY_CHANGE_WAIT_MS ? 'pending' : 'unresolved';
}

/** Whether the notice's handyman leads its job. */
async function leads(
  scope: BusinessScope,
  notice: Pick<HandymanNotice, 'jobId' | 'contractorPartyId'>,
): Promise<boolean> {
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
  return Boolean(lead);
}

/** Whether the desk's cancellation of the job released him from it (`releaseLead`'s `job_cancelled`). */
async function releasedByCancel(
  scope: BusinessScope,
  notice: Pick<HandymanNotice, 'jobId' | 'contractorPartyId'>,
): Promise<boolean> {
  const [released] = await scope.tx
    .select({ id: schema.assignments.id })
    .from(schema.assignments)
    .where(
      and(
        eq(schema.assignments.businessId, scope.businessId),
        eq(schema.assignments.jobId, notice.jobId),
        eq(schema.assignments.contractorPartyId, notice.contractorPartyId),
        eq(schema.assignments.role, 'lead'),
        eq(schema.assignments.releasedReason, 'job_cancelled'),
      ),
    );
  return Boolean(released);
}

async function hasCustomerMedia(scope: BusinessScope, jobId: string) {
  const { documents } = schema;
  const [found] = await scope.tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, jobId),
        inArray(documents.kind, ['customer_photo', 'customer_video']),
      ),
    )
    .limit(1);
  return found !== undefined;
}

/** Why a notice's tries ran out, from the error its last try ended with: a pay result not recorded yet, a worker lost its lease, or anything else. */
export type NoticeFailure = 'pay_wait' | 'lease_lost' | 'other';

export function noticeFailureOf(lastError: string | undefined): NoticeFailure {
  if (lastError === undefined) return 'other';
  if (/the pay change of \S+ (is not recorded yet|is still not recorded)/.test(lastError)) return 'pay_wait';
  if (lastError.includes('no worker survived an attempt')) return 'lease_lost';
  return 'other';
}

/**
 * Whether a notice of changed work that ran out of tries is still to be sent: its final failure (the error the
 * last try ended with) was a wait on pay or a lost lease, it is identifiable (never an older option notice no acceptance can be matched to,
 * nor a notice of no accepted change), the gate has no answer yet for its message key, and Ben has not closed its card. It is when its own acceptance's
 * result is still unrecorded, or was recorded since: the resumed try sends it through the gate under its own
 * message key, which repeats nothing already sent. Any other failure, such as a provider's, is no business of pay.
 */
export async function payNoticeAwaitsRecord(
  scope: BusinessScope,
  notice: { jobId: string; contractorPartyId: string; subjectId: string; idempotencyKey: string },
  now: Date,
  failure: NoticeFailure,
): Promise<boolean> {
  if (failure === 'other') return false;
  if (
    await closedMessageUnsent(scope, {
      key: notice.idempotencyKey,
      refusal: `${HANDYMAN_NOTICE_REFUSAL}pay_unresolved`,
    })
  )
    return false;
  // The gate already answered this message key (sent, pending, refused, failed): a lost lease or a later failure
  // changes nothing about it, and the gate would only repeat that answer.
  if (await sendResultOf(scope, notice.idempotencyKey)) return false;
  const state = await payChangeState(scope, notice, now);
  if (state === 'pending' || state === 'unresolved') return true;
  // Settled covers a notice of no accepted change too: only its own recorded result is a pay wait that ended.
  return state === 'settled' && (await recordedPayChange(scope, notice)) !== null;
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
  const { kind } = notice;
  if (RETIRED.some((retired) => retired === kind)) return { outcome: 'skipped', reason: 'retired' };
  const prepared = await withBusiness(db, context, async (scope) => {
    const facts = await factsOf(scope, notice.jobId);
    if (!facts) return { skip: 'no_job' as const };
    let unled = false;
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
    } else if (GAP_UNTAKEN.has(notice.kind as HandymanNoticeKind)) {
      // They may not hold the job: what makes it theirs to hear of is that they asked.
      const [asked] = await scope.tx
        .select({ id: schema.gapOffers.id })
        .from(schema.gapOffers)
        .where(
          and(
            eq(schema.gapOffers.businessId, scope.businessId),
            eq(schema.gapOffers.jobId, notice.jobId),
            eq(schema.gapOffers.contractorPartyId, notice.contractorPartyId),
          ),
        );
      if (!asked) return { skip: 'no_job' as const };
      unled = !(await leads(scope, notice));
    } else if (notice.kind === 'night_visit') {
      // Only the handyman the chain is asking now, while it asks him: a passed or late notice says nothing.
      const [asked] = await scope.tx
        .select({ id: schema.nightVisits.id })
        .from(schema.nightVisits)
        .where(
          and(
            eq(schema.nightVisits.businessId, scope.businessId),
            eq(schema.nightVisits.visitJobId, notice.jobId),
            eq(schema.nightVisits.offeredTo, notice.contractorPartyId),
            eq(schema.nightVisits.status, 'offered'),
          ),
        );
      if (!asked) return { skip: 'no_job' as const };
    } else if (notice.kind === 'job_cancelled') {
      // He no longer holds it: what makes it his to hear of is that the cancellation released him.
      if (!(await releasedByCancel(scope, notice))) return { skip: 'no_job' as const };
    } else if (notice.kind !== 'offer' && !(await leads(scope, notice))) {
      return { skip: 'no_job' as const };
    }
    const origin = await originOf(scope);
    const fromCompletion = notice.kind === 'complaint' && notice.about === 'completion';
    // A job they do not hold has no page of theirs: the Feed is where they saw it.
    const page =
      notice.kind === 'open_days' || notice.kind === 'job_cancelled'
        ? DAYS_PAGE
        : notice.kind === 'night_visit'
          ? `/night-visits/${notice.jobId}`
          : unled
            ? FEED_PAGE
            : MESSAGE_PAGES.has(notice.kind as HandymanNoticeKind) && !fromCompletion
              ? `/jobs/${notice.jobId}/messages`
              : `/jobs/${notice.jobId}`;
    const link = `${origin ?? ''}${page}`;
    let lead: string = fromCompletion ? COMPLETION_COMPLAINT : LEADS[notice.kind as HandymanNoticeKind];
    if (notice.kind === 'offer' && notice.answerWithinMinutes)
      lead = `A job has been offered to you. Please answer within ${answerWords(notice.answerWithinMinutes)}.`;
    if (notice.kind === 'night_visit' && notice.answerWithinMinutes)
      lead = `An emergency needs making safe tonight and you are on call. Accept in the app within ${answerWords(notice.answerWithinMinutes)}: the address comes once you do.`;
    if (notice.kind === 'completion_returned') {
      const missing = await completionMissing(scope, notice.jobId);
      if (missing)
        lead = `Your job could not be signed off yet. Still needed: ${missing}. Add it in the app.`;
    }
    if (notice.kind === 'date_change' || notice.kind === 'booked' || notice.kind === 'gap_booked') {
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
      const when = bookingWords(booking.days, booking.slot);
      lead =
        notice.kind === 'booked'
          ? `A customer has booked and paid: your job is booked for ${when}.`
          : notice.kind === 'gap_booked'
            ? `${LEADS.gap_booked} Your job is now booked for ${when}.`
            : `Your job is now booked for ${when}.`;
      if (notice.kind === 'booked') {
        const until = await openHandBack(scope, notice, (deps.now ?? (() => new Date()))());
        if (until) lead += ` Cannot do it? Hand it back in the app by ${handBackWords(until)}.`;
        if (notice.about === 'check_photos') {
          const check = (await hasCustomerMedia(scope, notice.jobId))
            ? 'Check the photos before you go.'
            : 'There are no photos, so check the work before you start.';
          lead += ` ${check} If the job is bigger, record the extra work on video.`;
        }
      }
    }
    if (notice.kind === 'job_cancelled') {
      // The day he was booked for: never a move still being asked, or a day held for an old offer,
      // which the cancel released with it.
      const [freed] = await scope.tx
        .select({ days: schema.bookings.days, slot: schema.bookings.slot })
        .from(schema.bookings)
        .where(
          and(
            eq(schema.bookings.businessId, scope.businessId),
            eq(schema.bookings.jobId, notice.jobId),
            eq(schema.bookings.contractorPartyId, notice.contractorPartyId),
            eq(schema.bookings.releasedReason, 'job_cancelled'),
            isNull(schema.bookings.changeOfBookingId),
            eq(schema.bookings.offerHold, false),
          ),
        )
        .orderBy(desc(schema.bookings.releasedAt))
        .limit(1);
      if (freed)
        lead = `A job of yours has been cancelled. You do not need to go on ${bookingWords(freed.days, freed.slot)}.`;
    }
    const rest = `${facts.title ? `${facts.title} in ${facts.area}. ` : `In ${facts.area}. `}${link}`;
    // His own pay is the one figure he is told: the guard against a price in a notice reads the rest.
    if (!isSafeHandymanNotice(`${lead} ${rest}`)) return { skip: 'unsafe_notice' as const };
    if (notice.kind === 'work_changed' || notice.kind === 'extra_visit_booked') {
      // The acceptance's state is read before its change: catch-up that commits between the two reads is
      // seen by the second, never missed. Only the acceptance's own recorded result settles it (a change, or
      // that it changed none); an acceptance not recorded yet is tried again (the queue retries a handler that
      // throws), one still unrecorded after the wait is held for Ben and tried again (the worker queues it again once
      // its tries ran out waiting on pay, with or without his card), and an option notice no acceptance
      // can be matched to is held for Ben and not retried.
      // Ben closed the card for this notice: he handled it, and a queued retry neither sends it nor raises another.
      if (
        await closedMessageUnsent(scope, {
          key: notice.idempotencyKey,
          refusal: `${HANDYMAN_NOTICE_REFUSAL}pay_unresolved`,
        })
      )
        return { skip: 'pay_handled' as const };
      const state = await payChangeState(scope, notice, (deps.now ?? (() => new Date()))());
      if (state === 'pending') throw new Error(`the pay change of ${notice.subjectId} is not recorded yet`);
      const change = await recordedPayChange(scope, notice);
      if (state === 'legacy') return { skip: 'pay_legacy' as const };
      if (change === null && state === 'unresolved') return { skip: 'pay_unresolved' as const };
      const words = payChangeWords(change ?? 0);
      if (words) lead = `${lead} ${words}`;
    }
    const body = `${lead} ${rest}`;
    return {
      message: {
        sender: 'system.handyman_notice' as const,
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
    if (prepared.skip === 'unsafe_notice' || prepared.skip === 'pay_unresolved')
      await holdHandymanNotice(db, context, notice, prepared.skip, deps.now);
    // An option notice queued before purchases had an identity cannot be matched to its acceptance: Ben
    // is told, and nothing is sent or retried on a guess.
    if (prepared.skip === 'pay_legacy') {
      await holdHandymanNotice(db, context, notice, 'pay_unresolved', deps.now);
      return { outcome: 'skipped', reason: 'pay_unresolved' };
    }
    // An unresolved pay change keeps the original notice recoverable: the job fails and the queue tries it again.
    if (prepared.skip === 'pay_unresolved')
      throw new Error(`the pay change of ${notice.subjectId} is still not recorded`);
    return { outcome: 'skipped', reason: prepared.skip };
  }
  if (!('message' in prepared)) return { outcome: 'skipped', reason: 'no_job' };
  if (!deps.providers) {
    await holdHandymanNotice(db, context, notice, 'providers_unconfigured', deps.now);
    return { outcome: 'skipped', reason: 'providers_unconfigured' };
  }
  const result = await sendMessage(db, context, prepared.message, { ...deps, providers: deps.providers });
  if (result.outcome === 'refused' || result.outcome === 'pending')
    await holdHandymanNotice(
      db,
      context,
      notice,
      result.outcome === 'refused' ? result.reason : 'pending',
      deps.now,
    );
  // A notice held for its unrecorded pay and sent now (resumed, or an idempotent retry of a known send)
  // no longer needs Ben: only that card closes, never one for a refusal or a pending send.
  if (result.outcome === 'sent')
    await withBusiness(db, context, (scope) =>
      clearMessageUnsent(scope, {
        key: notice.idempotencyKey,
        refusal: `${HANDYMAN_NOTICE_REFUSAL}pay_unresolved`,
        by: systemActor('handyman_notice'),
        ...(deps.now ? { at: deps.now() } : {}),
      }),
    );
  return result;
}
