/**
 * THE QUOTE WAIT: what a customer hears between "that's everything we need" and their quote, when it
 * does not go at once.
 *
 * Handy's price is approved by the system at once (`agent:picks`), on a job a handyman holds or not,
 * and the desk's turn sends it as its own reply, so nothing waits and no line is said (the founder,
 * 26 Nov 2026). Where it has not gone, and no version of the quote has gone to her, the customer is
 * told once, honestly, in the desk's own reply:
 *
 *   within_the_hour  working hours, with somebody to offer the job to, and the promised time still
 *                    inside working hours: "We'll have your price over within the hour."
 *   when_open        the promised time does not fit before the day closes, or the business is shut:
 *                    no "within the hour" and no morning (the founder, 24 Nov 2026): the price is
 *                    on its way, with no time promised. Nothing is sent later for it: Handy's own
 *                    link still goes at once, at any hour.
 *   no_handyman      no handyman fits the job yet: the customer is told we will come back to them,
 *                    nothing more is promised, and the quote goes once somebody fits.
 *   review           a price still held for Ben's check from when big or complex ones were (his
 *                    `quote_review` card): a no-promise line, whatever the hour (rulings 159 and 273).
 *
 * A desk reply carries the no_handyman line itself; where none did, `sendNoHandymanNotice` says it
 * once, for the unsent-quote sweep that found nobody fits.
 *
 * `quoteWaitFor` makes that decision in code; no model chooses the line or writes it. Each line is a
 * setting read over its default (`QUOTE_WAIT_SETTINGS` in @handy-os/contracts).
 *
 * Once a wait message that promises a price has gone (`startQuoteWait`), two clocks run from it, in working minutes on
 * the offer clock, so neither falls due overnight. The desk's turn puts them on the queue behind every
 * wait line but `no_handyman` and `review`: they settle as `quote_sent` when Handy's link goes, and say
 * or raise something only if that link has still not gone.
 *
 *   quote.wait_update  after `updateMinutes` (45) with no quote sent, the customer gets one fixed
 *                      update. Once only for a wait message, and never after the quote has gone, the
 *                      thread is held for Ben (he has taken the conversation, or the case holds an
 *                      item for him), the customer has opted out or the job has closed.
 *   quote.wait_alert   after `alertMinutes` (90) with still no quote sent, Ben has a card naming the
 *                      job, since when the customer has waited (ruling 248) and why the quote cannot
 *                      go, only where the system has no next step of its own. While it has one (a
 *                      queued send, a message still to read, the unsent-quote sweep, a job no
 *                      handyman fits yet) the alert is asked again later. No second card when the
 *                      job is already his.
 *
 * The wait follows the version it was told about: once its link has gone, a later version replaces
 * it or the job closes, neither clock says anything and the card closes.
 */
import {
  exceptionKey,
  isRegisteredSettingKey,
  QUOTE_WAIT_SETTINGS,
  QUOTE_WAIT_UPDATE_TEMPLATE,
  quoteWaitFrom,
  systemActor,
  type Actor,
  type QuoteWaitSettingKey,
  type QuoteWaitSettings,
  type UnsentQuoteState,
  quoteLinkSendKeys,
} from '@handy-os/contracts';
import {
  conversationOf,
  customerInputSequence,
  ENDED_JOB_STAGES,
  sendMessage,
  sendStatusesByKey,
  type GateDeps,
  type SendResult,
} from '@handy-os/comms';
import {
  enqueueJob,
  queueSchema,
  schema,
  withBusiness,
  writeSetting,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import {
  caseFileOfJob,
  firstNameOf,
  hasPendingQuoteInput,
  openException,
  raiseException,
} from '@handy-os/desk';
import { optOutsOfParty } from '@handy-os/identity';
import {
  awaitsRelease,
  jobAwaitsReview,
  lastSentQuote,
  loadQuoteVersion,
  PICKS_APPROVER,
  quoteLinkWasSent,
} from '@handy-os/quoting';
import { addWorkingMinutes, isWithinClock, workingMillisBetween } from '@handy-os/scheduling';
import { and, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { DEFAULT_OFFER_CLOCK } from './settings';
import { nobodyEligible } from './picks';
import { readUnsentQuote } from './unsent-quotes';

const { exceptions, jobs, parties, quoteVersions, quotes, settings, turns } = schema;

/** Who sends the update and raises Ben's card. */
export const QUOTE_WAIT = systemActor('quote_wait');

export const QUOTE_WAIT_SETTING_KEYS = Object.keys(QUOTE_WAIT_SETTINGS) as QuoteWaitSettingKey[];

export class QuoteWaitSettingError extends Error {
  override name = 'QuoteWaitSettingError';
}

/** The quote-wait settings for this business. A missing or unreadable row is the default, never an error. */
export async function readQuoteWaitSettings(scope: BusinessScope): Promise<QuoteWaitSettings> {
  const rows = await scope.tx
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), inArray(settings.key, QUOTE_WAIT_SETTING_KEYS)));
  return quoteWaitFrom(Object.fromEntries(rows.map((row) => [row.key, row.value])));
}

/**
 * Change one quote-wait setting. The value is held to its shape, and the update must still fall
 * before Ben's alert: an update after the card would tell the customer "nearly there" about a job
 * already handed to him.
 */
export async function setQuoteWaitSetting(
  scope: BusinessScope,
  key: string,
  value: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  if (!Object.hasOwn(QUOTE_WAIT_SETTINGS, key) || !isRegisteredSettingKey(key))
    throw new QuoteWaitSettingError(`${key} is not a quote-wait setting`);
  const parsed = QUOTE_WAIT_SETTINGS[key as QuoteWaitSettingKey].safeParse(value);
  if (!parsed.success) throw new QuoteWaitSettingError(`${key} was not given a valid value`);
  const current = await readQuoteWaitSettings(scope);
  const update = key === 'quote_wait.update_minutes' ? (parsed.data as number) : current.updateMinutes;
  const alert = key === 'quote_wait.alert_minutes' ? (parsed.data as number) : current.alertMinutes;
  if (update >= alert)
    throw new QuoteWaitSettingError('the update must fall before the alert: update_minutes < alert_minutes');
  const { changed } = await writeSetting(scope, { key, value: parsed.data, by });
  return { changed };
}

export type QuoteWaitPromise = 'within_the_hour' | 'when_open' | 'no_handyman' | 'review';

/** What the desk's reply tells the customer about the wait, and which promise the words make. */
export interface QuoteWaitWords {
  promise: QuoteWaitPromise;
  line: string;
}

/**
 * The wait line for a draft the desk has just made, or null when there is nothing to wait for: the
 * draft sends itself (the instant SKU path), has already been decided, or its job has ended.
 * `covered` is the matcher's answer to whether anybody can be offered the job.
 */
export async function quoteWaitFor(
  scope: BusinessScope,
  input: { jobId: string; versionId: string; covered: boolean },
  now: Date,
): Promise<QuoteWaitWords | null> {
  const wait = await readQuoteWaitSettings(scope);
  const version = await loadQuoteVersion(scope, input.versionId);
  if (version?.jobId === input.jobId && awaitsRelease(version))
    return { promise: 'review', line: wait.reviewLine };
  if (!input.covered) return { promise: 'no_handyman', line: wait.noHandymanLine };
  // A draft is still to go, and so is Handy's own price, approved by the system, until its link has:
  // where the desk's turn sends it as its own reply (the founder, 26 Nov 2026), this line never goes
  // beside it (`deliverQuote` in @handy-os/agents' desk turn); it is said only when that send could
  // not be made on the turn. No line is said once any version of the quote has gone to her.
  if (!version || version.jobId !== input.jobId) return null;
  const onItsWay =
    version.status === 'approved' &&
    version.approvedBy === PICKS_APPROVER &&
    !(await quoteLinkWasSent(scope, version.id));
  if (version.status !== 'draft' && !onItsWay) return null;
  if (await lastSentQuote(scope, version.quoteId)) return null;
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  if (!job || job.closedAt || (ENDED_JOB_STAGES as readonly string[]).includes(job.stage)) return null;
  // The promise is kept only if the whole promised time is working time: the offer clock stops at
  // the day's close, and Ben, asked at five to, is not answering until the morning.
  const promised = new Date(now.getTime() + wait.promiseMinutes * 60_000);
  const fits =
    isWithinClock(now, DEFAULT_OFFER_CLOCK) &&
    workingMillisBetween(now, promised, DEFAULT_OFFER_CLOCK) >= wait.promiseMinutes * 60_000;
  return fits
    ? { promise: 'within_the_hour', line: wait.line }
    : { promise: 'when_open', line: wait.closedLine };
}

/**
 * The wait message has gone (`turnId`, sent at `sentAt`): put its two clocks on the queue, in the
 * caller's transaction. Asked again for the same message it changes nothing.
 */
export async function startQuoteWait(
  scope: BusinessScope,
  input: { jobId: string; versionId: string; turnId: string; sentAt: Date },
  now: Date,
): Promise<void> {
  const wait = await readQuoteWaitSettings(scope);
  const payload = { jobId: input.jobId, versionId: input.versionId, turnId: input.turnId };
  await enqueueJob(
    scope,
    {
      type: 'quote.wait_update',
      payload,
      dedupeKey: `quote.wait_update:${input.turnId}`,
      runAt: addWorkingMinutes(input.sentAt, wait.updateMinutes, DEFAULT_OFFER_CLOCK),
    },
    now,
  );
  await enqueueJob(
    scope,
    {
      type: 'quote.wait_alert',
      payload,
      dedupeKey: `quote.wait_alert:${input.turnId}`,
      runAt: addWorkingMinutes(input.sentAt, wait.alertMinutes, DEFAULT_OFFER_CLOCK),
    },
    now,
  );
}

/** Why a wait needs nothing more, when it does not. */
export type QuoteWaitSettled =
  | 'no_wait_message'
  | 'job_closed'
  | 'quote_sent'
  | 'quote_pending'
  | 'quote_unknown'
  | 'quote_replaced'
  | 'quote_closed'
  | 'next_step_owned'
  | 'held_for_ben'
  | 'with_ben'
  | 'opted_out';

interface StandingWait {
  customerPartyId: string;
  conversationId: string | null;
  waitingSince: Date;
  /** A send of the waited quote whose provider never said what became of it. */
  unknownSend: boolean;
}

/** How long an alert is left before it is asked again, where the system still has a next step. */
const OWNED_RECHECK_MS = 30 * 60_000;

async function deferQuoteWait(
  scope: BusinessScope,
  input: { jobId: string; versionId: string; turnId: string },
  type: 'quote.wait_update' | 'quote.wait_alert',
  now: Date,
  delayMs = 3 * 60_000,
): Promise<void> {
  const runAt = new Date(now.getTime() + delayMs);
  await enqueueJob(
    scope,
    {
      type,
      payload: input,
      dedupeKey: `${type}:${input.turnId}:pending:${runAt.toISOString()}`,
      runAt,
    },
    now,
  );
}

/**
 * Where a wait stands: still waiting, or why not. The order is the order the reasons matter in: a
 * wait message that never went, a job that ended, and a quote that has gone or been replaced settle
 * it outright.
 */
async function standingWait(
  scope: BusinessScope,
  input: { jobId: string; versionId: string; turnId: string },
  type: 'quote.wait_update' | 'quote.wait_alert',
  now: Date,
): Promise<StandingWait | { settled: QuoteWaitSettled }> {
  const [message] = await scope.tx
    .select({ occurredAt: turns.occurredAt, conversationId: turns.conversationId })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.id, input.turnId),
        eq(turns.direction, 'outbound'),
        inArray(turns.status, ['sent', 'delivered']),
      ),
    );
  if (!message) return { settled: 'no_wait_message' };
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt, customerPartyId: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
    .for('no key update');
  if (!job || job.closedAt || (ENDED_JOB_STAGES as readonly string[]).includes(job.stage))
    return { settled: 'job_closed' };
  const waited = await loadQuoteVersion(scope, input.versionId);
  if (!waited || waited.jobId !== input.jobId) return { settled: 'no_wait_message' };
  const versions = await scope.tx
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, input.jobId),
        eq(quoteVersions.quoteId, waited.quoteId),
        gte(quoteVersions.versionNo, waited.versionNo),
      ),
    );
  const statuses = [
    ...(
      await sendStatusesByKey(
        scope,
        versions.flatMap(({ id }) => quoteLinkSendKeys(id)),
      )
    ).values(),
  ];
  if (statuses.some((status) => status === 'sent' || status === 'delivered'))
    return { settled: 'quote_sent' };
  if (waited.status === 'superseded') return { settled: 'quote_replaced' };
  if (type === 'quote.wait_update' && statuses.includes('unknown')) return { settled: 'quote_unknown' };
  if (!statuses.includes('unknown') && statuses.includes('pending')) {
    await deferQuoteWait(scope, input, type, now);
    return { settled: 'quote_pending' };
  }
  return {
    customerPartyId: job.customerPartyId,
    conversationId: message.conversationId,
    waitingSince: message.occurredAt,
    unknownSend: statuses.includes('unknown'),
  };
}

/** Ben already has this job's quote in front of him: the chain's hand-over, or a quote that is his to decide. */
async function withBen(scope: BusinessScope, jobId: string): Promise<boolean> {
  const open = await scope.tx
    .select({ kind: exceptions.kind, reason: exceptions.reason })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.jobId, jobId),
        isNull(exceptions.resolvedAt),
      ),
    );
  return open.some(
    (row) =>
      // A job held for a handyman's days is watched, not Ben's yet: the customer's wait still reaches him.
      (row.kind === 'unassigned' && row.reason !== 'awaiting_handyman_days') ||
      row.kind === 'outside_guardrails' ||
      (row.kind === 'held' &&
        ['visit_needed', 'quote_needs_review', 'quote_economics', 'quote_review', 'quote_not_sent'].includes(
          row.reason,
        )),
  );
}

async function sendQueued(scope: BusinessScope, versionId: string): Promise<boolean> {
  const { queueJobs } = queueSchema;
  const [row] = await scope.tx
    .select({ id: queueJobs.id })
    .from(queueJobs)
    .where(
      and(
        eq(queueJobs.businessId, scope.businessId),
        eq(queueJobs.type, 'quote.send_link'),
        eq(queueJobs.status, 'pending'),
        sql`${queueJobs.payload}->>'versionId' = ${versionId}`,
      ),
    )
    .limit(1);
  return !!row;
}

/**
 * Why the waited quote cannot go, where nothing in the system will move it. `owned`: something
 * will, or may once the world changes. `closed`: there is no longer a quote to wait for.
 */
async function whyUnsent(
  scope: BusinessScope,
  versionId: string,
  unknownSend: boolean,
  now: Date,
): Promise<{ why: UnsentQuoteState } | 'owned' | 'closed'> {
  const standing = await readUnsentQuote(scope, versionId, now);
  if (!standing) return 'closed';
  const { state, version } = standing;
  if (state === 'job_ended') return 'closed';
  // `ready`: the sweep sends it. `nobody_fits`: the sweep asks again as handymen join, and the
  // founder's week lists the job.
  if (state === 'ready' || state === 'nobody_fits') return 'owned';
  if (state === 'work_changed' && (await hasPendingQuoteInput(scope, version.jobId, version.id)))
    return 'owned';
  // A send nobody can answer for is not repeated by any queued try.
  if (state === 'not_gone' && !unknownSend && (await sendQueued(scope, version.id))) return 'owned';
  return { why: state };
}

export type QuoteWaitUpdateResult =
  { outcome: 'skipped'; reason: QuoteWaitSettled } | { outcome: 'sent' | 'not_sent'; result: SendResult };

/**
 * The one update to a customer still waiting for their price.
 *
 * Inside the customer's WhatsApp window the fixed line goes as free text; with the window shut it
 * goes as the proposed template `quote_wait_update_v1`, and where that is not yet approved nothing
 * is sent: free text never leaves outside the window.
 */
export async function sendQuoteWaitUpdate(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; versionId: string; turnId: string },
  deps: GateDeps,
): Promise<QuoteWaitUpdateResult> {
  const key = `quote_wait_update:${input.turnId}`;
  const now = deps.now ?? (() => new Date());
  const prepared = await withBusiness(db, context, async (scope) => {
    await deps.assertCurrent?.(scope);
    const wait = await standingWait(scope, input, 'quote.wait_update', now());
    if ('settled' in wait) return wait;
    const conversation = await conversationOf(scope, wait.customerPartyId);
    if (conversation?.control === 'human' || conversation?.humanHoldsThread)
      return { settled: 'held_for_ben' as const };
    if (((await caseFileOfJob(scope, input.jobId))?.file.held.length ?? 0) > 0)
      return { settled: 'held_for_ben' as const };
    // A redraft held for its check after the wait message went: "nearly there" would not be true.
    if (await jobAwaitsReview(scope, input.jobId)) return { settled: 'held_for_ben' as const };
    if ((await optOutsOfParty(scope, wait.customerPartyId)).some((optOut) => optOut.scope === 'all'))
      return { settled: 'opted_out' as const };
    const [customer] = await scope.tx
      .select({ name: parties.displayName })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, wait.customerPartyId)));
    return {
      ...wait,
      line: (await readQuoteWaitSettings(scope)).updateLine,
      firstName: firstNameOf(customer?.name),
      preparedThrough: await customerInputSequence(scope, wait.customerPartyId),
    };
  });
  if ('settled' in prepared) return { outcome: 'skipped', reason: prepared.settled };
  const message = {
    sender: 'system.quote_wait' as const,
    preparedThrough: prepared.preparedThrough,
    approver: QUOTE_WAIT,
    toPartyId: prepared.customerPartyId,
    channel: 'whatsapp' as const,
    body: prepared.line,
    jobId: input.jobId,
  };
  let result = await sendMessage(db, context, { ...message, idempotencyKey: key }, deps);
  if (result.outcome === 'refused' && result.reason === 'window_shut')
    result = await sendMessage(
      db,
      context,
      {
        ...message,
        template: {
          id: QUOTE_WAIT_UPDATE_TEMPLATE,
          variables: { ...(prepared.firstName ? { '1': prepared.firstName } : {}) },
        },
        idempotencyKey: `${key}:template`,
      },
      deps,
    );
  return { outcome: result.outcome === 'sent' ? 'sent' : 'not_sent', result };
}

export type QuoteWaitAlertResult =
  | { outcome: 'skipped'; reason: QuoteWaitSettled }
  | { outcome: 'raised'; exceptionId: string; waitingSince: Date };

/**
 * Ben's card for a customer still waiting for their price: the job, since when, and why the quote
 * cannot go. One card for a job (`quote_wait:<jobId>`); none when the job or its quote is already
 * his to decide, while the system has a next step, or once the quote has gone, been replaced or
 * closed. A customer who has opted out, or whose thread Ben holds, is still waiting on a price, so
 * the card is still raised.
 */
export async function raiseQuoteWaitAlert(
  scope: BusinessScope,
  input: { jobId: string; versionId: string; turnId: string },
  now: Date,
): Promise<QuoteWaitAlertResult> {
  const wait = await standingWait(scope, input, 'quote.wait_alert', now);
  if ('settled' in wait) return { outcome: 'skipped', reason: wait.settled };
  if (await withBen(scope, input.jobId)) return { outcome: 'skipped', reason: 'with_ben' };
  const unsent = await whyUnsent(scope, input.versionId, wait.unknownSend, now);
  if (unsent === 'closed') return { outcome: 'skipped', reason: 'quote_closed' };
  if (unsent === 'owned') {
    await deferQuoteWait(scope, input, 'quote.wait_alert', now, OWNED_RECHECK_MS);
    return { outcome: 'skipped', reason: 'next_step_owned' };
  }
  const key = exceptionKey.quoteWait(input.jobId);
  const open = await openException(scope, key);
  const raised =
    open ??
    (await raiseException(scope, {
      jobId: input.jobId,
      conversationId: wait.conversationId,
      kind: 'held',
      reason: 'quote_wait',
      context: {
        quoteWait: {
          turnId: input.turnId,
          waitingSince: wait.waitingSince.toISOString(),
          why: unsent.why,
        },
      },
      key,
      by: QUOTE_WAIT,
      at: now,
    }));
  return { outcome: 'raised', exceptionId: raised.id, waitingSince: wait.waitingSince };
}

export type NoHandymanNoticeResult =
  | { outcome: 'skipped'; reason: 'not_waiting' | 'already_told' | 'held_for_ben' | 'opted_out' }
  | { outcome: 'sent' | 'not_sent'; result: SendResult };

/**
 * Tells a customer whose standing draft no handyman fits that we will come back to them, in the
 * business's `noHandymanLine`, once for the version. Free text only: with their WhatsApp window shut
 * nothing is sent, and the founder's week still lists the job.
 */
export async function sendNoHandymanNotice(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; versionId: string },
  deps: GateDeps,
): Promise<NoHandymanNoticeResult> {
  const now = deps.now ?? (() => new Date());
  const prepared = await withBusiness(db, context, async (scope) => {
    await deps.assertCurrent?.(scope);
    const skipped = (reason: 'not_waiting' | 'already_told' | 'held_for_ben' | 'opted_out') => ({
      skipped: reason,
    });
    const version = await loadQuoteVersion(scope, input.versionId);
    if (!version || version.jobId !== input.jobId || version.status !== 'draft')
      return skipped('not_waiting');
    if (!(await nobodyEligible(scope, input.jobId, now()))) return skipped('not_waiting');
    const [job] = await scope.tx
      .select({ customerPartyId: jobs.customerPartyId })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
    const customerPartyId = job!.customerPartyId;
    const conversation = await conversationOf(scope, customerPartyId);
    if (conversation?.control === 'human' || conversation?.humanHoldsThread) return skipped('held_for_ben');
    if ((await optOutsOfParty(scope, customerPartyId)).some((optOut) => optOut.scope === 'all'))
      return skipped('opted_out');
    const line = (await readQuoteWaitSettings(scope)).noHandymanLine;
    if (conversation) {
      const said = await scope.tx
        .select({ body: turns.body })
        .from(turns)
        .where(
          and(
            eq(turns.businessId, scope.businessId),
            eq(turns.conversationId, conversation.conversationId),
            eq(turns.direction, 'outbound'),
            inArray(turns.status, ['sent', 'delivered']),
            gte(turns.occurredAt, version.createdAt),
          ),
        );
      if (said.some((turn) => turn.body.includes(line))) return skipped('already_told');
    }
    return { customerPartyId, line, preparedThrough: await customerInputSequence(scope, customerPartyId) };
  });
  if ('skipped' in prepared) return { outcome: 'skipped', reason: prepared.skipped! };
  const result = await sendMessage(
    db,
    context,
    {
      sender: 'system.quote_wait',
      preparedThrough: prepared.preparedThrough,
      approver: QUOTE_WAIT,
      toPartyId: prepared.customerPartyId,
      channel: 'whatsapp',
      body: prepared.line,
      jobId: input.jobId,
      idempotencyKey: `quote_no_handyman:${input.versionId}`,
    },
    deps,
  );
  return { outcome: result.outcome === 'sent' ? 'sent' : 'not_sent', result };
}
