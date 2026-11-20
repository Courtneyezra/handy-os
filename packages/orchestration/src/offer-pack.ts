/**
 * The offer pack: what a handyman sees before he says yes (PRD requirement 16). The brief (the job's
 * title and scope summary), the call summary from Ben's call, the draft quote's lines with their
 * time and materials, and the days his diary could take it, each with its route reason. His pay and
 * the clock are on the offer card; the media are on the job sheet, read the same way.
 *
 * Only the handyman the offer is open to may read it, and only while it is open. He has been offered
 * the job, not given it: nothing in the pack says whose home it is. The call summary is Ben's note
 * of the work, read for contact details first (`withoutContactDetails`), and the brief carries the
 * area, never the door.
 *
 * Accepting takes the job's lock (`respondToOffer`); a second accept, his own or anyone's, is refused
 * with the reason (`offerRefusal`).
 *
 * THE SEAMS. The call summary is read from Ben's confirmed call notes on the case until WP2's
 * transcript extraction writes a summary there; the days come from `offerDays` (the straight-line
 * drive estimate) until WP5's routing sidecar answers `suggest_slots` through the same provider.
 *
 * Proved by offer-pack.test.ts and the V1 journey `sequential-offers-with-expiry`.
 */
import { isUuid, knownName, type BenCallFacts } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { caseFileOfJob } from '@handy-os/desk';
import { withoutContactDetails } from '@handy-os/domain';
import { loadPaidCheckout } from '@handy-os/money';
import type { Principal } from '@handy-os/identity';
import { loadCurrentQuoteVersions } from '@handy-os/quoting';
import { loadJobBooking } from '@handy-os/scheduling';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { offerDays } from './day';
import {
  JobAlreadyAssignedError,
  JobNotOpenError,
  OfferClosedError,
  OfferNotFoundError,
  offerPickDays,
  type OfferPickDays,
} from './offers';

const { assignments, jobs, objectives, offers, parties } = schema;

export interface OfferPack {
  offerId: string;
  jobId: string;
  brief: { title: string; summary: string | null };
  /** What Ben heard on the call, contact details taken out. Null when there was no call. */
  callSummary: string | null;
  /** The draft quote's lines: the work, its time and its materials. No price. */
  draftQuote: Array<{
    description: string;
    minutes: number;
    materials: Array<{ name: string; quantity: number }>;
  }>;
  /** Days his diary could take it, best first, each with why in route terms. */
  suggestedDays: Array<{ day: string; grouped: boolean; reason: string }>;
  /** The days the customer has already booked, when the job is being moved to him. Null for any other offer. */
  booked: { days: string[]; slot: 'am' | 'pm' | 'full_day' } | null;
  /**
   * He has opened no working days: he accepts only by picking at least one of these, inside the
   * customer's window. Null when his diary already has a free day for it.
   */
  pickDays: { urgency: OfferPickDays['urgency']; through: string; days: string[] } | null;
}

export type CallSummarySource = (scope: BusinessScope, jobId: string) => Promise<string | null>;
export type OfferDaysSource = typeof offerDays;

export interface OfferPackSources {
  callSummary?: CallSummarySource;
  days?: OfferDaysSource;
}

/** Ben's confirmed call notes on the job's case: the newest, its `job` line, without the name he took down. */
const CALL_RECORD = /^call_record:[0-9a-f-]{36}(?::post_call_decided)?$/;
export const benCallSummary: CallSummarySource = async (scope, jobId) => {
  const held = await caseFileOfJob(scope, jobId);
  if (!held) return null;
  for (let i = held.file.facts.length - 1; i >= 0; i--) {
    const fact = held.file.facts[i]!;
    if (!CALL_RECORD.test(fact.key)) continue;
    try {
      const facts = JSON.parse(fact.value) as Partial<BenCallFacts>;
      if (typeof facts.job === 'string' && facts.job.trim())
        return withoutContactDetails(facts.job.trim(), typeof facts.name === 'string' ? [facts.name] : []);
    } catch {
      continue;
    }
  }
  return null;
};

const summaryOf = (scope: unknown): string | null => {
  const value = scope && typeof scope === 'object' ? (scope as { summary?: unknown }).summary : null;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
};

/** The pack for an offer open to this handyman. */
export async function offerPack(
  scope: BusinessScope,
  input: { offerId: string; by: Principal },
  now: Date = new Date(),
  sources: OfferPackSources = {},
): Promise<OfferPack> {
  if (!isUuid(input.offerId)) throw new OfferNotFoundError(input.offerId);
  const [row] = await scope.tx
    .select({
      offerId: offers.id,
      jobId: offers.jobId,
      contractorPartyId: offers.contractorPartyId,
      response: offers.response,
      expiresAt: offers.expiresAt,
      awaitingDays: offers.awaitingDays,
      title: objectives.title,
      scope: jobs.scope,
      customerName: parties.displayName,
    })
    .from(offers)
    .innerJoin(jobs, and(eq(jobs.businessId, offers.businessId), eq(jobs.id, offers.jobId)))
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobs.customerPartyId)))
    .where(and(eq(offers.businessId, scope.businessId), eq(offers.id, input.offerId)));
  // An offer made to somebody else does not exist for him.
  if (!row || input.by.businessId !== scope.businessId || row.contractorPartyId !== input.by.partyId)
    throw new OfferNotFoundError(input.offerId);
  if (row.response !== null) throw new OfferClosedError(row.offerId, row.response);
  if (now.getTime() >= row.expiresAt.getTime()) throw new OfferClosedError(row.offerId, 'timed_out');

  const customerName = knownName(row.customerName);
  const names = customerName ? [customerName] : [];
  const note = await (sources.callSummary ?? benCallSummary)(scope, row.jobId);
  const quote = (await loadCurrentQuoteVersions(scope, [row.jobId])).get(row.jobId);
  // A job the customer has already booked is offered with its day: it is not his to choose.
  const standing = await loadJobBooking(scope, row.jobId);
  const booked = standing?.status === 'confirmed' ? { days: standing.days, slot: standing.slot } : null;
  const days = booked
    ? []
    : await (sources.days ?? offerDays)(
        scope,
        { jobId: row.jobId, contractorPartyId: row.contractorPartyId },
        now,
      );
  const pick = row.awaitingDays && !booked ? await offerPickDays(scope, row.jobId, now) : null;
  const lines = (quote?.lines ?? []).filter((line) => !booked || line.status !== 'declined');
  const gift = booked ? (await loadPaidCheckout(scope, row.jobId))?.welcomeGift : null;
  const work = lines.map((line) => ({
    description: withoutContactDetails(line.description, names),
    minutes: line.minutes,
    materials: line.materials.map((material) => ({
      name: withoutContactDetails(material.name, names),
      quantity: material.quantity,
    })),
  }));
  if (gift)
    work.push({
      description: withoutContactDetails(gift.label, names),
      minutes: gift.minutes,
      materials: [],
    });
  const summary = booked ? work.map((line) => line.description).join('\n') : summaryOf(row.scope);
  return {
    offerId: row.offerId,
    jobId: row.jobId,
    brief: {
      title: booked
        ? work.map((line) => line.description).join('; ')
        : withoutContactDetails(row.title, names),
      summary: summary === null ? null : withoutContactDetails(summary, names),
    },
    callSummary: note === null ? null : withoutContactDetails(note, names),
    draftQuote: work,
    suggestedDays: days,
    booked,
    pickDays: pick ? { urgency: pick.urgency, through: pick.through, days: pick.days } : null,
  };
}

/** Why an answer to an offer was refused, as a word the app shows a sentence for. */
export type OfferRefusal = 'taken' | 'expired' | 'closed';

/**
 * The reason a second accept (or any late answer) is refused: the job went to someone, the time ran
 * out, or the offer was otherwise answered or the job closed.
 */
export function offerRefusal(error: unknown): OfferRefusal | null {
  if (error instanceof JobAlreadyAssignedError) return 'taken';
  if (error instanceof OfferClosedError)
    return error.response === 'timed_out' ? 'expired' : error.response === 'accepted' ? 'taken' : 'closed';
  if (error instanceof JobNotOpenError) return 'closed';
  return null;
}

/**
 * The reason for a refused answer, read after the refusal: `taken` whenever somebody else now holds
 * the job, whatever closed his offer first. Ids only are read.
 */
export async function offerRefusalReason(
  scope: BusinessScope,
  input: { offerId: string; partyId: string },
  error: unknown,
): Promise<OfferRefusal | null> {
  const reason = offerRefusal(error);
  if (!reason || !isUuid(input.offerId)) return reason;
  const [holder] = await scope.tx
    .select({ id: assignments.id })
    .from(offers)
    .innerJoin(
      assignments,
      and(eq(assignments.businessId, offers.businessId), eq(assignments.jobId, offers.jobId)),
    )
    .where(
      and(
        eq(offers.businessId, scope.businessId),
        eq(offers.id, input.offerId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
        ne(assignments.contractorPartyId, input.partyId),
      ),
    );
  return holder ? 'taken' : reason;
}
