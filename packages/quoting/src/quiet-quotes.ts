/**
 * Quote links customers have had and not booked, read from the record: what Ben's 8am brief counts
 * and what his home watches. It reads only. Nothing here sends, queues or hands anything over.
 */
import { quoteVersionSendKeys, sendTurnsByKey } from '@handy-os/comms';
import {
  QUOTE_FOLLOW_UP_STEPS,
  type QuoteFollowUpStep,
  type QuoteReach,
  type QuoteStop,
} from '@handy-os/contracts';
import { queueSchema, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { customerWroteAfter, quoteFollowUpsSent, quotePageStepsOf, quoteReachOf } from './follow-up-record';
import { nextMorningFollowUpDue } from './follow-up-times';
import { BEFORE_BOOKING } from './quote-links';

const { events, jobs, quotes, quoteVersions, turns } = schema;
const { queueJobs } = queueSchema;

export interface UnbookedQuote {
  jobId: string;
  versionId: string;
  customerPartyId: string;
  /** The message that first carried this version's link to the customer, and when it went. */
  linkTurnId: string;
  sentAt: Date;
  reach: QuoteReach;
  /** The recorded reason they stopped, while no later step has taken them past it. */
  stop: QuoteStop | null;
}

/** The first send of a version's link that reached the customer. */
function firstArrival(versionId: string, tries: Awaited<ReturnType<typeof sendTurnsByKey>>) {
  const [first] = [...tries]
    .filter(([key]) => key.startsWith(`quote.link:${versionId}`))
    .map(([, send]) => send)
    .filter((send) => send.status === 'sent' || send.status === 'delivered')
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  return first;
}

/** The message that first carried a version's link to the customer, or null while none has reached them. */
export async function quoteFirstArrival(
  scope: BusinessScope,
  versionId: string,
): Promise<{ turnId: string; at: Date } | null> {
  const tries = await sendTurnsByKey(scope, await quoteVersionSendKeys(scope, [versionId]));
  return firstArrival(versionId, tries) ?? null;
}

/** When a version's link first reached the customer, or null while it has not. */
export async function quoteFirstSentAt(scope: BusinessScope, versionId: string): Promise<Date | null> {
  return (await quoteFirstArrival(scope, versionId))?.at ?? null;
}

/**
 * The approved quotes, on jobs still open and not booked, whose link first reached the customer from
 * `from` up to, not including, `until`. Newest first.
 */
export async function unbookedQuotesSent(
  scope: BusinessScope,
  { from, until, only }: { from: Date; until: Date; only?: readonly string[] },
): Promise<UnbookedQuote[]> {
  if (only && !only.length) return [];
  const standing = await scope.tx
    .select({ versionId: quoteVersions.id, jobId: jobs.id, customerPartyId: jobs.customerPartyId })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .innerJoin(jobs, and(eq(jobs.businessId, quotes.businessId), eq(jobs.id, quotes.jobId)))
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quoteVersions.status, 'approved'),
        isNull(jobs.closedAt),
        inArray(jobs.stage, [...BEFORE_BOOKING]),
        ...(only ? [inArray(quoteVersions.id, [...only])] : []),
      ),
    );
  const tries = await sendTurnsByKey(
    scope,
    await quoteVersionSendKeys(
      scope,
      standing.map((quote) => quote.versionId),
    ),
  );
  const out: UnbookedQuote[] = [];
  for (const quote of standing) {
    const first = firstArrival(quote.versionId, tries);
    if (!first || first.at < from || first.at >= until) continue;
    const page = await quotePageStepsOf(scope, quote.versionId);
    // The payment can be on the record before the job moves on to accepted.
    if (page.names.has('paid')) continue;
    out.push({
      ...quote,
      linkTurnId: first.turnId,
      sentAt: first.at,
      reach: quoteReachOf(page.names),
      stop: page.stop,
    });
  }
  return out.sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime() || a.jobId.localeCompare(b.jobId));
}

async function turnOnRecord(scope: BusinessScope, turnId: string) {
  const [turn] = await scope.tx
    .select({ at: turns.occurredAt, seq: events.seq })
    .from(turns)
    .innerJoin(
      events,
      and(
        eq(events.businessId, turns.businessId),
        eq(events.subjectId, turns.id),
        eq(events.type, 'turn.recorded'),
      ),
    )
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  return turn ?? null;
}

/**
 * When follow-up 2 is due while it has not gone, and the message it is timed from: the latest the
 * queue holds one for, at the latest time the queue has moved it to. A link with none queued is
 * timed from the link itself: 9 AM the next day.
 */
async function secondFollowUpPlan(scope: BusinessScope, quote: UnbookedQuote) {
  const queued = await scope.tx
    .select({ payload: queueJobs.payload, runAt: queueJobs.runAt })
    .from(queueJobs)
    .where(
      and(
        eq(queueJobs.businessId, scope.businessId),
        eq(queueJobs.type, 'quote.follow_up'),
        sql`${queueJobs.payload}->>'versionId' = ${quote.versionId}`,
        sql`${queueJobs.payload}->>'step' = 'second'`,
      ),
    );
  let plan: { seq: number; at: Date; due: number } | null = null;
  for (const job of queued) {
    const anchor = await turnOnRecord(scope, (job.payload as { anchorTurnId: string }).anchorTurnId);
    if (!anchor) continue;
    if (!plan || anchor.seq > plan.seq) plan = { ...anchor, due: job.runAt.getTime() };
    else if (anchor.seq === plan.seq) plan.due = Math.max(plan.due, job.runAt.getTime());
  }
  if (plan) return plan;
  const link = await turnOnRecord(scope, quote.linkTurnId);
  return link && { ...link, due: nextMorningFollowUpDue(link.at, null).getTime() };
}

/**
 * The follow-ups that have gone for an unbooked quote, and whether it has gone quiet: follow-up 2
 * has gone, or its time has passed, and the customer has not written since, a message intake kept
 * and has not recorded included.
 */
export async function quoteQuietness(
  scope: BusinessScope,
  quote: UnbookedQuote,
  now: Date,
): Promise<{ quiet: boolean; followUps: QuoteFollowUpStep[] }> {
  const sent = await quoteFollowUpsSent(scope, quote.jobId, quote.versionId);
  const followUps = QUOTE_FOLLOW_UP_STEPS.filter((step) => sent.has(step));
  // The message a reply has to come after; none while follow-up 2's time has not come.
  let after: { seq: number; at: Date } | null = null;
  const second = sent.get('second');
  if (second) after = await turnOnRecord(scope, second.turnId);
  else {
    const plan = await secondFollowUpPlan(scope, quote);
    if (plan && plan.due <= now.getTime()) after = plan;
  }
  return {
    quiet: after !== null && !(await customerWroteAfter(scope, quote.customerPartyId, after)),
    followUps,
  };
}
