/**
 * What the record holds about a quote a customer has not booked: their steps on the quote page, the
 * follow-ups that have gone, and whether they have written since. The worker's follow-ups and the
 * desk's quiet-quote watch both read these here, so they cannot disagree on them.
 */
import { pictureWord } from './quote-outcomes';
import { unrecordedInboundSince } from '@handy-os/comms';
import {
  HOUSE_RULE_SETTINGS,
  houseRulesFrom,
  QuoteStop,
  type QuoteFollowUpStep,
  type QuotePageInteractionName,
  type QuoteReach,
} from '@handy-os/contracts';
import { schema, type BusinessScope, notLandlordJoin } from '@handy-os/db';
import { upgradeCaseFile, urgencyReadingOf, type CaseFile, type UrgencyReading } from '@handy-os/desk';
import { and, asc, eq, gt, gte, inArray } from 'drizzle-orm';

const { bridgeCalls, caseFiles, conversations, events, turns } = schema;

/** The house rules as the record holds them: the call line's switch and the price it applies from. */
export async function houseRulesOf(scope: BusinessScope) {
  return houseRulesFrom(
    Object.fromEntries(
      (
        await scope.tx
          .select({ key: schema.settings.key, value: schema.settings.value })
          .from(schema.settings)
          .where(
            and(
              eq(schema.settings.businessId, scope.businessId),
              inArray(schema.settings.key, Object.keys(HOUSE_RULE_SETTINGS)),
            ),
          )
      ).map((row) => [row.key, row.value]),
    ),
  );
}

/** A tap on Book, or any step after it: where a customer who has not paid stopped. */
const BOOKING_STEPS: ReadonlySet<QuotePageInteractionName> = new Set([
  'book_tapped',
  'book_blocked',
  'wallet_shown',
  'wallet_day_changed',
  'review_shown',
  'review_left',
  'address_asked',
  'address_invalid',
  'address_saved',
  'pay_tapped',
  'wallet_cancelled',
  'payment_waiting',
  'payment_resumed',
  'payment_cancel_tapped',
  'payment_returned',
  'payment_unconfirmed',
  'card_declined',
]);

/** A step that shows they got past whatever stopped them before it. */
const PAST_A_STOP: ReadonlySet<QuotePageInteractionName> = new Set([
  'wallet_shown',
  'review_shown',
  'address_saved',
  'pay_tapped',
  'payment_waiting',
]);

/** What the customer has done on the quote page for this version. */
export async function quotePageStepsOf(scope: BusinessScope, versionId: string) {
  const rows = await scope.tx
    .select({ payload: events.payload, at: events.occurredAt })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote_page.interaction'),
        eq(events.subjectId, versionId),
      ),
    )
    .orderBy(asc(events.seq));
  const steps = rows.map((row) => row.payload as { name: QuotePageInteractionName; reason?: string });
  // Each step is recorded the first time only, so a stop stands until a step new to them passes it.
  let stop: QuoteStop | null = null;
  for (const { name, reason } of steps) {
    // The event record is never rewritten, so a stop without a reason it can name is passed over.
    const stopped = QuoteStop.safeParse({ step: name, reason });
    if (stopped.success) stop = stopped.data;
    else if (PAST_A_STOP.has(name)) stop = null;
  }
  const firstAt = (name: QuotePageInteractionName) =>
    rows.find((_, index) => steps[index]!.name === name)?.at ?? null;
  return {
    names: new Set(steps.map((step) => step.name)),
    /** When the customer first opened the quote and first tapped Book; null while they have not. */
    firstOpenedAt: firstAt('quote_opened'),
    bookTappedAt: firstAt('book_tapped'),
    lastAt: rows.reduce<Date | null>((last, row) => (last && last > row.at ? last : row.at), null),
    stop,
  };
}

export function quoteReachOf(names: ReadonlySet<QuotePageInteractionName>): QuoteReach {
  if ([...names].some((name) => BOOKING_STEPS.has(name))) return 'book';
  return names.has('quote_opened') ? 'opened' : 'unopened';
}

/** The follow-ups that have gone for a version, whichever message each was timed from. */
export async function quoteFollowUpsSent(
  scope: BusinessScope,
  jobId: string,
  versionId: string,
): Promise<Map<QuoteFollowUpStep, { turnId: string; at: Date }>> {
  const rows = await scope.tx
    .select({ turnId: events.subjectId, payload: events.payload, at: events.occurredAt })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote.followed_up'),
        eq(events.jobId, jobId),
      ),
    );
  return new Map(
    rows
      .map((row) => ({ ...(row.payload as { quoteVersionId: string; step: QuoteFollowUpStep }), ...row }))
      .filter((row) => row.quoteVersionId === versionId)
      .map((row) => [row.step, { turnId: row.turnId, at: row.at }]),
  );
}

/**
 * Whether the customer has written since the message recorded at `since.seq` on the event record, at
 * `since.at`: a turn of theirs in any conversation, or a message from one of their numbers that intake
 * kept and has not recorded; a landlord's join message is not writing. The record's order, not the clock,
 * says which turn came first; a kept
 * message has no place on the record, so its arrival time is read against `since.at`.
 */
export async function customerWroteAfter(
  scope: BusinessScope,
  partyId: string,
  since: { seq: number; at: Date },
): Promise<boolean> {
  const [wrote] = await scope.tx
    .select({ id: turns.id })
    .from(events)
    .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.recorded'),
        gt(events.seq, since.seq),
        eq(turns.direction, 'inbound'),
        notLandlordJoin,
        eq(conversations.partyId, partyId),
      ),
    )
    .limit(1);
  return !!wrote || (await unrecordedInboundSince(scope, partyId, since.at));
}

/** The least a call must have connected for the customer to have spoken to us (the captain's plan for human contact on quotes). */
export const SPOKE_TO_US_SECONDS = 20;

/** How long after a call a message may still pick up from it ("good to speak with you"). */
export const SPOKE_RECENTLY_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Whether the customer has had a phone call with a person that connected for at least
 * `SPOKE_TO_US_SECONDS`, whoever rang, at any time or only since `recent.since`. A voicemail never
 * connects a bridge, and a chat is not a call.
 */
export async function spokeToUs(
  scope: BusinessScope,
  partyId: string,
  recent?: { since: Date },
): Promise<boolean> {
  const [call] = await scope.tx
    .select({ id: bridgeCalls.id })
    .from(bridgeCalls)
    .where(
      and(
        eq(bridgeCalls.businessId, scope.businessId),
        eq(bridgeCalls.customerPartyId, partyId),
        inArray(bridgeCalls.status, ['connected', 'completed']),
        gte(bridgeCalls.durationSeconds, SPOKE_TO_US_SECONDS),
        ...(recent ? [gte(bridgeCalls.occurredAt, recent.since)] : []),
      ),
    )
    .limit(1);
  return !!call;
}

/**
 * Whether a quote's first follow-up offers a call: the quote is at or over the call threshold (and the
 * call line is on), the customer has not spoken to us, and they have not turned a call down on any
 * of their jobs (ruling 250: never offered again after a no).
 */
export async function followUpOffersCall(
  scope: BusinessScope,
  input: { partyId: string; totalPence: number; declinedCall: boolean },
): Promise<boolean> {
  if (input.declinedCall) return false;
  const rules = await houseRulesOf(scope);
  if (!rules.quoteCallLine || input.totalPence < rules.callThresholdPence) return false;
  return !(await spokeToUs(scope, input.partyId));
}

/**
 * How urgent the customer's words make the job, for timing the first follow-up: the most urgent
 * reading on any of the job's case files (urgent over standard over no rush), standard where none reads.
 */
export function urgencyOfCases(files: readonly CaseFile[]): UrgencyReading {
  const readings = files.map(urgencyReadingOf);
  if (readings.includes('urgent')) return 'urgent';
  return readings.includes('standard') || !readings.length ? 'standard' : 'no_rush';
}

export async function followUpUrgencyOf(scope: BusinessScope, jobId: string): Promise<UrgencyReading> {
  return urgencyOfCases(
    (
      await scope.tx
        .select({ record: caseFiles.record })
        .from(caseFiles)
        .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.jobId, jobId)))
    ).map((row) => upgradeCaseFile(row.record as unknown as CaseFile)),
  );
}

/** Whether any of the job's conversations holds that she compared prices, named a budget or asked for the best one. */
export async function priceFocusedOf(scope: BusinessScope, jobId: string): Promise<boolean> {
  const rows = await scope.tx
    .select({ record: caseFiles.record })
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.jobId, jobId)));
  return rows.some((row) => pictureWord(row.record, 'priceSensitivity', 'none') !== 'none');
}
