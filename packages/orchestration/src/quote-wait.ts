/**
 * THE QUOTE WAIT: what a customer hears between "that's everything we need" and their quote, when a
 * handyman has to price the job.
 *
 * A quote that sends itself (a matched SKU, `authorizeSkuAutoSend`) is with the customer in moments
 * and is not waited for: that path is untouched. Every other draft goes to a handyman, down the offer
 * chain or straight to the job's lead, and takes as long as he takes. The customer is told so once,
 * honestly, in the desk's own reply:
 *
 *   within_the_hour  working hours, with somebody to offer the job to, and the promised time still
 *                    inside working hours: "We'll have your price over within the hour."
 *   when_open        the promised time does not fit before the day closes, or the business is shut:
 *                    no "within the hour"; the price follows once it is open.
 *   no_handyman      nobody can be offered the job, or the chain is already with Ben: he comes back
 *                    to the customer, and nothing more is promised.
 *
 * `quoteWaitFor` makes that decision in code; no model chooses the line or writes it. Each line is a
 * setting read over its default (`QUOTE_WAIT_SETTINGS` in @handy-os/contracts).
 *
 * Once the wait message has gone (`startQuoteWait`), two clocks run from it, in working minutes on
 * the offer clock, so neither falls due overnight:
 *
 *   quote.wait_update  after `updateMinutes` (45) with no quote sent, the customer gets one fixed
 *                      update. Once only for a wait message, and never after the quote has gone, the
 *                      thread is held for Ben (he has taken the conversation, or the case holds an
 *                      item for him), the customer has opted out or the job has closed.
 *   quote.wait_alert   after `alertMinutes` (90) with still no quote sent, Ben has a card naming the
 *                      job and since when the customer has waited. No second card when the offer
 *                      chain has already handed him the job, or the quote is already his to decide.
 *
 * The offer chain's own timing is untouched: these clocks only read where it has got to.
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
  schema,
  withBusiness,
  writeSetting,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { caseFileOfJob, firstNameOf, openException, raiseException } from '@handy-os/desk';
import { optOutsOfParty } from '@handy-os/identity';
import { loadQuoteVersion } from '@handy-os/quoting';
import { addWorkingMinutes, isWithinClock, workingMillisBetween } from '@handy-os/scheduling';
import { and, eq, gte, inArray, isNull } from 'drizzle-orm';
import { DEFAULT_OFFER_CLOCK } from './settings';

const { assignments, exceptions, jobs, parties, quoteVersions, quotes, settings, turns } = schema;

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

export type QuoteWaitPromise = 'within_the_hour' | 'when_open' | 'no_handyman';

/** What the desk's reply tells the customer about the wait, and which promise the words make. */
export interface QuoteWaitWords {
  promise: QuoteWaitPromise;
  line: string;
}

async function liveLead(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [lead] = await scope.tx
    .select({ id: assignments.id })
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
  return !!lead;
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
  if (!input.covered) return { promise: 'no_handyman', line: wait.noHandymanLine };
  const version = await loadQuoteVersion(scope, input.versionId);
  // Only a draft waits on a handyman: an auto-sent SKU quote is approved the moment it is drafted.
  if (!version || version.jobId !== input.jobId || version.status !== 'draft') return null;
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt, escalatedToOperatorAt: jobs.escalatedToOperatorAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  if (!job || job.closedAt || (ENDED_JOB_STAGES as readonly string[]).includes(job.stage)) return null;
  // The chain went to Ben on an earlier round and no handyman holds the job: it is still his to place.
  if (job.escalatedToOperatorAt && !(await liveLead(scope, input.jobId)))
    return { promise: 'no_handyman', line: wait.noHandymanLine };
  // The promise is kept only if the whole promised time is working time: the offer clock stops at
  // the day's close, and a handyman asked at five to is not answering until the morning.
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
  | 'held_for_ben'
  | 'with_ben'
  | 'opted_out';

interface StandingWait {
  customerPartyId: string;
  conversationId: string | null;
  waitingSince: Date;
}

async function deferQuoteWait(
  scope: BusinessScope,
  input: { jobId: string; versionId: string; turnId: string },
  type: 'quote.wait_update' | 'quote.wait_alert',
  now: Date,
): Promise<void> {
  const runAt = new Date(now.getTime() + 3 * 60_000);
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
 * wait message that never went, a job that ended, and a quote that has gone settle it outright.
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
        versions.flatMap(({ id }) => [
          `quote.link:${id}`,
          `quote.link:${id}:template`,
          `quote.link:${id}:email`,
        ]),
      )
    ).values(),
  ];
  if (statuses.some((status) => status === 'sent' || status === 'delivered'))
    return { settled: 'quote_sent' };
  if (type === 'quote.wait_update' && statuses.includes('unknown')) return { settled: 'quote_unknown' };
  if (!statuses.includes('unknown') && statuses.includes('pending')) {
    await deferQuoteWait(scope, input, type, now);
    return { settled: 'quote_pending' };
  }
  return {
    customerPartyId: job.customerPartyId,
    conversationId: message.conversationId,
    waitingSince: message.occurredAt,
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
      row.kind === 'unassigned' ||
      row.kind === 'outside_guardrails' ||
      (row.kind === 'held' && ['visit_needed', 'quote_needs_review', 'quote_economics'].includes(row.reason)),
  );
}

export type QuoteWaitUpdateResult =
  { outcome: 'skipped'; reason: QuoteWaitSettled } | { outcome: 'sent' | 'not_sent'; result: SendResult };

class QuoteWaitSettledError extends Error {
  override name = 'QuoteWaitSettledError';
  constructor(readonly reason: QuoteWaitSettled) {
    super(`the quote wait is settled: ${reason}`);
  }
}

/**
 * The one update to a customer still waiting for their price. The read happens first; the send is
 * the gate's own transaction, which checks the wait again before anything goes on the wire, so a
 * quote sent between the two wins. Run twice, it sends once: the key is the wait message's.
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
  /** Still waiting, and nobody but the desk speaking to them: or why the update does not go. */
  const due = async (scope: BusinessScope): Promise<StandingWait | { settled: QuoteWaitSettled }> => {
    const wait = await standingWait(scope, input, 'quote.wait_update', now());
    if ('settled' in wait) return wait;
    const conversation = await conversationOf(scope, wait.customerPartyId);
    if (conversation?.control === 'human' || conversation?.humanHoldsThread)
      return { settled: 'held_for_ben' };
    if (((await caseFileOfJob(scope, input.jobId))?.file.held.length ?? 0) > 0)
      return { settled: 'held_for_ben' };
    if ((await optOutsOfParty(scope, wait.customerPartyId)).some((optOut) => optOut.scope === 'all'))
      return { settled: 'opted_out' };
    return wait;
  };
  const prepared = await withBusiness(db, context, async (scope) => {
    await deps.assertCurrent?.(scope);
    const wait = await due(scope);
    if ('settled' in wait) return wait;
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
  const gate: GateDeps = {
    ...deps,
    assertCurrent: async (scope) => {
      await deps.assertCurrent?.(scope);
      const wait = await due(scope);
      if ('settled' in wait) throw new QuoteWaitSettledError(wait.settled);
    },
  };
  const message = {
    sender: 'system.quote_wait' as const,
    preparedThrough: prepared.preparedThrough,
    approver: QUOTE_WAIT,
    toPartyId: prepared.customerPartyId,
    channel: 'whatsapp' as const,
    body: prepared.line,
    jobId: input.jobId,
  };
  let result: SendResult;
  try {
    result = await sendMessage(db, context, { ...message, idempotencyKey: key }, gate);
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
        gate,
      );
  } catch (error) {
    if (error instanceof QuoteWaitSettledError) {
      if (error.reason === 'quote_pending')
        await withBusiness(db, context, async (scope) => {
          await deps.assertCurrent?.(scope);
          await deferQuoteWait(scope, input, 'quote.wait_update', now());
        });
      return { outcome: 'skipped', reason: error.reason };
    }
    throw error;
  }
  return { outcome: result.outcome === 'sent' ? 'sent' : 'not_sent', result };
}

export type QuoteWaitAlertResult =
  | { outcome: 'skipped'; reason: QuoteWaitSettled }
  | { outcome: 'raised'; exceptionId: string; waitingSince: Date };

/**
 * Ben's card for a customer still waiting for their price: the job, and since when. One card for a
 * job (`quote_wait:<jobId>`); none when the chain has already handed him the job or the quote is
 * already his to decide, and none once the quote has gone or the job has closed. A customer who has
 * opted out, or whose thread Ben holds, is still waiting on a price, so the card is still raised.
 */
export async function raiseQuoteWaitAlert(
  scope: BusinessScope,
  input: { jobId: string; versionId: string; turnId: string },
  now: Date,
): Promise<QuoteWaitAlertResult> {
  const wait = await standingWait(scope, input, 'quote.wait_alert', now);
  if ('settled' in wait) return { outcome: 'skipped', reason: wait.settled };
  if (await withBen(scope, input.jobId)) return { outcome: 'skipped', reason: 'with_ben' };
  const key = exceptionKey.quoteWait(input.jobId);
  const open = await openException(scope, key);
  const raised =
    open ??
    (await raiseException(scope, {
      jobId: input.jobId,
      conversationId: wait.conversationId,
      kind: 'held',
      reason: 'quote_wait',
      context: { quoteWait: { turnId: input.turnId, waitingSince: wait.waitingSince.toISOString() } },
      key,
      by: QUOTE_WAIT,
      at: now,
    }));
  return { outcome: 'raised', exceptionId: raised.id, waitingSince: wait.waitingSince };
}
