/**
 * Offering a short-notice gap: a handyman with a free time that starts soon asks one flexible
 * booking's customer whether they want it. The time is held in their diary for the two hours the
 * customer has to say yes; a yes books it and frees the job's old place, and a no, silence or an ask
 * that never reached them leaves the booking exactly as it was. Prices, pay and who may take a job are
 * customer picks' own (`./picks`).
 */
import { randomUUID } from 'node:crypto';
import {
  GAP_ANSWER_HOURS,
  greetingFirstName,
  isUuid,
  partyActor,
  quotePagePath,
  systemActor,
  type DiarySlot,
  type HandymanNotifyKind,
} from '@handy-os/contracts';
import { customerInputSequence, dayWords, type GateDeps, type SendResult } from '@handy-os/comms';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { findQuoteLinkForJob } from '@handy-os/quoting';
import {
  arrivalWords,
  BookingNotConfirmedError,
  holdEarlierTime,
  loadJobBooking,
  lockDiary,
  moveToEarlierTime,
  releaseHold,
  sendVisitWords,
  SlotUnavailableError,
  ukDay,
  ukParts,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import {
  asksAreOpen,
  askedToday,
  closeGapOffer,
  gapTimes,
  pendingGapOf,
  type GapOfferRow,
} from './gap-offers';
import { isTreeJob } from './assignments';
import {
  barredUntil,
  eligibleHandymen,
  heldBookingOf,
  leadOf,
  liveClaimOf,
  lockJob,
  PicksRefusal,
  setClaim,
  takeClaim,
} from './picks';

const { gapOffers, jobs, parties } = schema;

const PICKS = systemActor('picks');

async function offerOf(scope: BusinessScope, offerId: string): Promise<GapOfferRow | null> {
  if (!isUuid(offerId)) return null;
  const [row] = await scope.tx
    .select()
    .from(gapOffers)
    .where(and(eq(gapOffers.businessId, scope.businessId), eq(gapOffers.id, offerId)));
  return row ?? null;
}

async function tellHandyman(
  scope: BusinessScope,
  offer: GapOfferRow,
  kind: Extract<HandymanNotifyKind, 'gap_booked' | 'gap_kept' | 'gap_unsent'>,
  now: Date,
): Promise<void> {
  await enqueueJob(
    scope,
    {
      type: 'handyman.notify',
      payload: {
        jobId: offer.jobId,
        contractorPartyId: offer.contractorPartyId,
        kind,
        subjectId: offer.id,
      },
      dedupeKey: `handyman.${kind}:${offer.id}`,
    },
    now,
  );
}

/**
 * The handyman offers a free time to a flexible job's customer. The job is one nobody has taken that
 * they may take, or one booked to them for a later day. Its customer is asked once a day, and only in
 * asking hours.
 */
export async function offerGap(
  scope: BusinessScope,
  input: { jobId: string; contractorPartyId: string; day: string; slot: DiarySlot },
  now: Date,
): Promise<{ offerId: string }> {
  const { jobId, contractorPartyId, day, slot } = input;
  const job = await lockJob(scope, jobId);
  if (!job || job.closedAt) throw new PicksRefusal('closed');
  const claim = await liveClaimOf(scope, jobId);
  if (!claim?.flexThrough || claim.status === 'awaiting_payment') throw new PicksRefusal('closed');
  if (claim.status === 'claimed') {
    if (claim.contractorPartyId !== contractorPartyId) throw new PicksRefusal('not_yours');
  } else {
    if (await leadOf(scope, jobId)) throw new PicksRefusal('taken');
    if (await barredUntil(scope, contractorPartyId, now)) throw new PicksRefusal('barred');
    // The customer's yes could never be carried out: Ben places the tree team.
    if (await isTreeJob(scope, jobId)) throw new PicksRefusal('not_eligible');
    const eligible = await eligibleHandymen(scope, jobId, now);
    if (!eligible.some((h) => h.partyId === contractorPartyId)) throw new PicksRefusal('not_eligible');
  }
  if (!asksAreOpen(now)) throw new PicksRefusal('outside_hours');
  // One whose time ran out and the queue has not closed yet is closed here, so it cannot block this one.
  const stale = await pendingGapOf(scope, jobId);
  if (stale && stale.expiresAt <= now) await lapse(scope, stale, now);
  else if (stale) throw new PicksRefusal('asked_today');
  if (await askedToday(scope, jobId, now)) throw new PicksRefusal('asked_today');
  await lockDiary(scope, contractorPartyId);
  const offered = (await gapTimes(scope, claim, contractorPartyId, now)).find(
    (time) => time.day === day && time.slot === slot,
  );
  if (!offered) throw new PicksRefusal('day_unavailable');
  const minutes = claim.status === 'claimed' ? (await loadJobBooking(scope, jobId))!.minutes : claim.minutes;
  const by = partyActor(contractorPartyId);
  const expiresAt = new Date(now.getTime() + GAP_ANSWER_HOURS * 3_600_000);
  const hold = await holdEarlierTime(
    scope,
    { jobId, contractorPartyId, day, slot, minutes, until: expiresAt, by },
    now,
  );
  const offerId = randomUUID();
  await scope.tx.insert(gapOffers).values({
    id: offerId,
    businessId: scope.businessId,
    jobId,
    claimId: claim.id,
    contractorPartyId,
    holdBookingId: hold.bookingId,
    day,
    slot,
    askedDay: ukDay(now),
    askedAt: now,
    expiresAt,
    status: 'pending',
  });
  await appendEvent(scope, {
    type: 'gap_offer.asked',
    actor: by,
    subjectId: offerId,
    payload: {
      jobId,
      claimId: claim.id,
      contractorPartyId,
      day,
      slot,
      expiresAt: expiresAt.toISOString(),
    },
    idempotencyKey: `gap_offer.asked:${offerId}`,
    occurredAt: now,
    jobId,
    partyId: contractorPartyId,
  });
  await enqueueJob(
    scope,
    { type: 'picks.gap_ask', payload: { offerId }, dedupeKey: `picks.gap_ask:${offerId}` },
    now,
  );
  await enqueueJob(
    scope,
    {
      type: 'picks.gap_lapse',
      payload: { offerId },
      dedupeKey: `picks.gap_lapse:${offerId}`,
      runAt: expiresAt,
    },
    now,
  );
  return { offerId };
}

/**
 * The customer answers. A yes inside the time moves the booking to the offered time and frees its old
 * place; a no frees the held time and changes nothing else. `gone` when there is nothing left to say
 * yes to: the time ran out, the job moved on, or the handyman's day can no longer take it. The same
 * answer given twice answers the same.
 */
export async function answerGap(
  scope: BusinessScope,
  input: { jobId: string; offerId: string; take: boolean },
  now: Date,
): Promise<'accepted' | 'declined' | 'gone'> {
  const job = await lockJob(scope, input.jobId);
  const offer = await offerOf(scope, input.offerId);
  if (!job || !offer || offer.jobId !== input.jobId) return 'gone';
  const said = input.take ? 'accepted' : 'declined';
  if (offer.status !== 'pending') return offer.status === said ? said : 'gone';
  if (offer.expiresAt <= now) return 'gone';
  const by = partyActor(job.customerPartyId);
  if (!input.take) {
    await closeGapOffer(scope, offer, 'declined', by, now);
    await tellHandyman(scope, offer, 'gap_kept', now);
    return 'declined';
  }
  const claim = await liveClaimOf(scope, offer.jobId);
  const handyman = offer.contractorPartyId;
  const unpicked = claim?.status === 'open';
  const stands =
    !job.closedAt &&
    claim?.id === offer.claimId &&
    claim.flexThrough !== null &&
    (unpicked
      ? !(await leadOf(scope, offer.jobId)) &&
        !(await barredUntil(scope, handyman, now)) &&
        !(await isTreeJob(scope, offer.jobId)) &&
        (await eligibleHandymen(scope, offer.jobId, now)).some((h) => h.partyId === handyman)
      : claim.status === 'claimed' && claim.contractorPartyId === handyman);
  if (stands) {
    try {
      // A savepoint: a time that can no longer be booked leaves the booking and its old place alone.
      await scope.tx.transaction(async (tx) => {
        const inner = { ...scope, tx };
        // Closed before the claim changes, which would otherwise void it.
        await closeGapOffer(inner, offer, 'accepted', by, now);
        const picked = { day: offer.day, slot: offer.slot };
        if (unpicked) {
          await releaseHold(inner, { bookingId: offer.holdBookingId, reason: 'replaced', by }, now);
          await takeClaim(inner, job, claim!, { contractorPartyId: handyman, picked, by }, now);
        } else {
          await moveToEarlierTime(inner, { jobId: offer.jobId, holdId: offer.holdBookingId, by }, now);
          await setClaim(
            inner,
            claim!,
            { ...picked, holdBookingId: await heldBookingOf(inner, offer.jobId) },
            by,
            now,
          );
        }
        await tellHandyman(inner, offer, 'gap_booked', now);
      });
      return 'accepted';
    } catch (error) {
      if (!(error instanceof SlotUnavailableError) && !(error instanceof BookingNotConfirmedError))
        throw error;
    }
  }
  await closeGapOffer(scope, offer, 'void', PICKS, now);
  return 'gone';
}

async function lapse(scope: BusinessScope, offer: GapOfferRow, now: Date): Promise<void> {
  await closeGapOffer(scope, offer, 'lapsed', PICKS, now);
  await tellHandyman(scope, offer, 'gap_kept', now);
}

/** The two hours ran out with no yes: the held time is freed and nothing else changes. */
export async function lapseGap(
  scope: BusinessScope,
  offerId: string,
  now: Date,
): Promise<'lapsed' | 'skipped'> {
  const found = await offerOf(scope, offerId);
  if (!found) return 'skipped';
  await lockJob(scope, found.jobId);
  const offer = await offerOf(scope, offerId);
  if (!offer || offer.status !== 'pending' || offer.expiresAt > now) return 'skipped';
  await lapse(scope, offer, now);
  return 'lapsed';
}

/** The ask never reached the customer: the time is freed, they may be asked again, and the handyman is told. */
async function gapUnsent(scope: BusinessScope, offerId: string, now: Date): Promise<void> {
  const found = await offerOf(scope, offerId);
  if (!found) return;
  await lockJob(scope, found.jobId);
  const offer = await offerOf(scope, offerId);
  if (!offer || offer.status !== 'pending') return;
  await closeGapOffer(scope, offer, 'unsent', PICKS, now);
  await tellHandyman(scope, offer, 'gap_unsent', now);
}

/** "1.30pm": a moment by the UK clock, as the customer reads it. */
function ukClockWords(at: Date): string {
  const { hour, minute } = ukParts(at);
  const minutes = minute ? `.${String(minute).padStart(2, '0')}` : '';
  return `${hour % 12 || 12}${minutes}${hour < 12 ? 'am' : 'pm'}`;
}

export const gapAskWords = (ask: {
  handymanName: string;
  day: string;
  slot: DiarySlot;
  answerBy: Date;
  url: string;
}): string =>
  `${ask.handymanName} is free earlier and can do your job on ${dayWords(ask.day)}, arriving ${arrivalWords(ask.slot)}. To take that time, say yes here by ${ukClockWords(ask.answerBy)} today: ${ask.url}\n\nIf you do not, nothing changes. Your price stays the same.`;

/**
 * Sends the ask, on WhatsApp or else as the same words by text. One that cannot reach the customer in
 * asking hours is closed as unsent.
 */
export async function sendGapAsk(
  db: Database,
  context: BusinessContext,
  offerId: string,
  deps: Omit<GateDeps, 'providers'> & { providers: GateDeps['providers'] | null; webBaseUrl?: string },
): Promise<SendResult | { outcome: 'skipped'; reason: 'not_current' | 'unsendable' }> {
  const now = (deps.now ?? (() => new Date()))();
  const prepared = await withBusiness(db, context, async (scope) => {
    const offer = await offerOf(scope, offerId);
    if (!offer || offer.status !== 'pending' || offer.expiresAt <= now) return null;
    const [job] = await scope.tx
      .select({ customerPartyId: jobs.customerPartyId })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, offer.jobId)));
    const [handyman] = await scope.tx
      .select({ name: parties.displayName })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, offer.contractorPartyId)));
    return {
      offer,
      customerPartyId: job!.customerPartyId,
      handymanName: greetingFirstName(handyman?.name) ?? 'Your handyman',
      link: await findQuoteLinkForJob(scope, offer.jobId),
      preparedThrough: await customerInputSequence(scope, job!.customerPartyId),
    };
  });
  if (!prepared) return { outcome: 'skipped', reason: 'not_current' };
  const { offer, link } = prepared;
  const unsent = () => withBusiness(db, context, (scope) => gapUnsent(scope, offer.id, now));
  const { providers, webBaseUrl } = deps;
  if (!providers || !webBaseUrl || !link || !asksAreOpen(now)) {
    await unsent();
    return { outcome: 'skipped', reason: 'unsendable' };
  }
  const result = await sendVisitWords(
    db,
    context,
    {
      preparedThrough: prepared.preparedThrough,
      jobId: offer.jobId,
      customerPartyId: prepared.customerPartyId,
      customerFirstName: '',
      handymanName: prepared.handymanName,
      day: offer.day,
      slot: offer.slot,
      arrival: { kind: 'part' },
    },
    gapAskWords({
      handymanName: prepared.handymanName,
      day: offer.day,
      slot: offer.slot,
      answerBy: offer.expiresAt,
      url: `${webBaseUrl.replace(/\/+$/, '')}${quotePagePath(link.token)}`,
    }),
    `picks.gap_ask:${offer.id}`,
    { ...deps, providers },
  );
  if (result.outcome === 'refused') await unsent();
  return result;
}
