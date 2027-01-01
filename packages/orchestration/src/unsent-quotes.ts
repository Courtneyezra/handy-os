/**
 * A QUOTE NEVER SENT. A draft is priced only as it is written, so one left behind then would never be
 * looked at again. The watch reads the quotes themselves, so it finds such a draft whatever left it
 * behind, and takes each one standing for `DRAFT_GRACE_MS` to AI approval (`priceDraft`), asking
 * again who fits the job. A customer whose job nobody fits is told so, once for a version. It also
 * re-reads the diaries for each sent quote whose page found no day: the customer is told, and told
 * once more when one opens.
 *
 * Ben has a card only for a quote the system has no next step for: one that has stood past
 * `QUOTE_UNSENT_AFTER_HOURS`, which he sends or closes. Handymen price no quote, so a revision once
 * put to one to approve goes on the queue at once: nobody else is looking at it.
 *
 *   watchUnsentQuotes    closes the cards the rules no longer raise, sends the standing drafts, raises
 *                        one `quote_not_sent` card for each quote nothing will move, and closes a card
 *                        whose quote has since been sent, closed or replaced
 *                        A sent tenant's repair price keeps its card while the home is no longer the
 *                        payer's
 *   readUnsentQuote      where a card's quote stands now (`UNSENT_QUOTE_STATES`)
 *   readUnsentQuotes     the same for a screen's cards at once, locking nothing
 *   approveUnsentQuote   Ben's Send, up to the approved version; the caller delivers its link
 *   noteUndeliverable    the card then offers only Close: every keyed try a press can make is used
 *   closeUnsentQuote     Ben's Close: the quote is declined and nothing is sent. A price already sent
 *                        stands; only its card closes
 */
import {
  RETIRED_CARDS_ACTOR,
  RETIRED_OFFER_CARD_REASONS,
  exceptionKey,
  partyActor,
  QUOTE_UNSENT_AFTER_HOURS,
  systemActor,
  type Actor,
  type QuoteAvailabilityNotice,
  type UnsentQuoteState,
} from '@handy-os/contracts';
import { ENDED_JOB_STAGES } from '@handy-os/comms';
import { recordNobodyCouldTake } from './nobody-record';
import {
  enqueueJob,
  isTenantsRepair,
  queueSchema,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import {
  hasPendingQuoteInput,
  listOpenExceptions,
  loadCaseFile,
  noteBookableDates,
  openException,
  pendingQuoteInputs,
  raiseException,
  releaseItem,
  resolveException,
  saveCaseFile,
  type OpenException,
} from '@handy-os/desk';
import {
  addressesOfParties,
  addressesOfParty,
  can,
  loadPrincipal,
  PermissionDeniedError,
  repairLandlordStands,
} from '@handy-os/identity';
import {
  approveOrEditQuote,
  awaitsRelease,
  declineUnsentQuote,
  endReviewHold,
  heldForTenantsHome,
  instantPriceOf,
  judgeInstantPrice,
  loadQuoteVersion,
  loadQuoteVersions,
  overrideInstantPrice,
  passUnheldPrice,
  priceDraft,
  quoteLinkWasSent,
  quoteLinksWereSent,
  recordHonouredBelowFloor,
  reviewOf,
  sendHandyPrice,
  StaleQuoteVersionError,
  type QuoteVersionView,
} from '@handy-os/quoting';
import { eligibleForJob } from '@handy-os/scheduling';
import { and, asc, eq, inArray, isNull, like, lte, notInArray, or } from 'drizzle-orm';
import { liveLead, liveLeads } from './assignments';
import { dayOnOffer } from './paid-day';
import { openSentJob } from './picks';

const { checkouts, events, exceptions, jobs, quotes, quoteVersions } = schema;

/** Who raises the card, and closes it when its quote moved on without Ben. */
export const UNSENT_QUOTES = systemActor('unsent_quotes');
const REASON = 'quote_not_sent';
const HOUR = 60 * 60_000;
const ENDED: readonly string[] = ENDED_JOB_STAGES;
/** A draft this new may still be going out on the desk's turn that made it. */
export const DRAFT_GRACE_MS = 10 * 60_000;
/**
 * The words of a hold the desk used to put on a draft that waited for answers no question would
 * fetch. Nothing writes it now; the draft goes to AI approval once it is released.
 */
const UNREOPENED_DRAFT_HOLD = 'the draft waits on questions the gate does not reopen';

export interface UnsentQuoteStanding {
  version: QuoteVersionView;
  state: UnsentQuoteState;
}

/** Whether a version is one Ben may still have to send: not replaced, closed, or held for its check. */
const maySend = (version: QuoteVersionView) =>
  ['draft', 'revision', 'approved'].includes(version.status) && !awaitsRelease(version);

const jobFacts = {
  id: jobs.id,
  stage: jobs.stage,
  closedAt: jobs.closedAt,
  scopeVersion: jobs.scopeVersion,
  customerPartyId: jobs.customerPartyId,
  tenantPartyId: jobs.tenantPartyId,
  tenantDays: jobs.tenantDays,
};

/** What a version's state turns on beyond its own rows, asked only as far as it takes to place it. */
interface Questions {
  workPending(): Promise<boolean>;
  undeliverable(): Promise<boolean>;
  reachable(): Promise<boolean>;
  led(): Promise<boolean>;
}

async function stateOf(
  scope: BusinessScope,
  version: QuoteVersionView,
  job: {
    stage: string;
    closedAt: Date | null;
    scopeVersion: number;
    tenantPartyId: string | null;
    tenantDays: readonly unknown[] | null;
  },
  ask: Questions,
  now: Date,
): Promise<UnsentQuoteState> {
  if (job.closedAt || ENDED.includes(job.stage)) return 'job_ended';
  if (version.clarification != null) return 'sent_back';
  if (job.scopeVersion !== version.scopeVersion || (await ask.workPending())) return 'work_changed';
  if (await ask.undeliverable()) return 'undeliverable';
  // Found before any send: the refusal would be final for this version.
  if (!(await ask.reachable())) return 'no_address';
  // Her page would offer a booking that nobody can take: the price writer holds a new price on the
  // same check. A job a handyman holds has its handyman.
  if (!(await ask.led()) && !(await eligibleForJob(scope, version.jobId, now)).length) return 'nobody_fits';
  if (job.tenantPartyId && !(await repairLandlordStands(scope, version.jobId))) return 'not_their_home';
  // The link is not carried until then, so a Send now could only fail.
  if (!job.tenantDays?.length && (await isTenantsRepair(scope, version.jobId))) return 'awaiting_days';
  return version.status === 'approved' ? 'not_gone' : 'ready';
}

/**
 * A sent price is no longer the card's business, except a tenant's repair whose home has stopped
 * being the payer's: their page takes no money and tells them our team will be in touch.
 */
async function sentToAGoneHome(
  scope: BusinessScope,
  job: { id: string; stage: string; closedAt: Date | null; tenantPartyId: string | null },
): Promise<boolean> {
  if (!job.tenantPartyId || job.closedAt || ENDED.includes(job.stage)) return false;
  return !(await repairLandlordStands(scope, job.id));
}

/**
 * Which of these versions have been paid for. A tenant's emergency is booked on its landlord's plan
 * before its price goes, and that price has nothing left to send.
 */
async function paidVersions(scope: BusinessScope, versionIds: readonly string[]): Promise<Set<string>> {
  const rows = await scope.tx
    .select({ versionId: checkouts.quoteVersionId })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        inArray(checkouts.quoteVersionId, [...versionIds]),
        eq(checkouts.status, 'paid'),
      ),
    );
  return new Set(rows.map((row) => row.versionId));
}

const undeliverable = (card: OpenException | null | undefined) =>
  card?.kind === 'held' && !!card.context.unsentQuote?.undeliverable;

/**
 * Where a version stands. Null once it has been sent (bar `sent_not_their_home`), closed or replaced,
 * while it is held for its check, or when there is none. It locks the job and its customer (`hasPendingQuoteInput`), for the
 * callers that write on the answer; a screen reads `readUnsentQuotes`.
 */
export async function readUnsentQuote(
  scope: BusinessScope,
  versionId: string,
  now: Date,
): Promise<UnsentQuoteStanding | null> {
  const version = await loadQuoteVersion(scope, versionId);
  if (!version || !maySend(version)) return null;
  const sent = version.status === 'approved' && (await quoteLinkWasSent(scope, version.id));
  const [job] = await scope.tx
    .select(jobFacts)
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, version.jobId)));
  if (!job) return null;
  if (sent) return (await sentToAGoneHome(scope, job)) ? { version, state: 'sent_not_their_home' } : null;
  if (job.tenantPartyId && (await paidVersions(scope, [version.id])).has(version.id)) return null;
  const ask: Questions = {
    workPending: () => hasPendingQuoteInput(scope, version.jobId, version.id),
    undeliverable: async () =>
      undeliverable(await openException(scope, exceptionKey.quoteNotSent(version.id))),
    reachable: async () => (await addressesOfParty(scope, job.customerPartyId)).length > 0,
    led: async () => !!(await liveLead(scope, version.jobId)),
  };
  return { version, state: await stateOf(scope, version, job, ask, now) };
}

/**
 * `readUnsentQuote` for every version on a screen, by version id: absent where that answers null.
 * It locks nothing, and apart from asking who could take a job nobody holds, its queries do not
 * grow with the number of versions.
 */
export async function readUnsentQuotes(
  scope: BusinessScope,
  versionIds: readonly string[],
  now: Date,
): Promise<Map<string, UnsentQuoteStanding>> {
  const out = new Map<string, UnsentQuoteStanding>();
  const loaded = [...(await loadQuoteVersions(scope, versionIds)).values()].filter(maySend);
  const sent = await quoteLinksWereSent(
    scope,
    loaded.filter((version) => version.status === 'approved').map((version) => version.id),
  );
  if (!loaded.length) return out;
  const paid = await paidVersions(
    scope,
    loaded.map((version) => version.id),
  );
  const jobIds = loaded.map((version) => version.jobId);
  const jobRows = await scope.tx
    .select(jobFacts)
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, jobIds)));
  const pending = await pendingQuoteInputs(
    scope,
    loaded.map((version) => ({ jobId: version.jobId, versionId: version.id })),
  );
  const cards = new Map((await listOpenExceptions(scope)).map((card) => [card.key, card]));
  const addresses = await addressesOfParties(
    scope,
    jobRows.map((job) => job.customerPartyId),
  );
  const led = await liveLeads(scope, jobIds);
  for (const version of loaded) {
    const job = jobRows.find((row) => row.id === version.jobId);
    if (!job) continue;
    if (sent.has(version.id)) {
      if (await sentToAGoneHome(scope, job)) out.set(version.id, { version, state: 'sent_not_their_home' });
      continue;
    }
    if (job.tenantPartyId && paid.has(version.id)) continue;
    const ask: Questions = {
      workPending: async () => pending.has(version.id),
      undeliverable: async () => undeliverable(cards.get(exceptionKey.quoteNotSent(version.id))),
      reachable: async () => addresses.has(job.customerPartyId),
      led: async () => led.has(version.jobId),
    };
    out.set(version.id, { version, state: await stateOf(scope, version, job, ask, now) });
  }
  return out;
}

type OpenRow = Pick<typeof exceptions.$inferSelect, 'publicKey' | 'kind' | 'reason' | 'jobId' | 'context'>;

const openRows = (scope: BusinessScope): Promise<OpenRow[]> =>
  scope.tx
    .select({
      publicKey: exceptions.publicKey,
      kind: exceptions.kind,
      reason: exceptions.reason,
      jobId: exceptions.jobId,
      context: exceptions.context,
    })
    .from(exceptions)
    .where(and(eq(exceptions.businessId, scope.businessId), isNull(exceptions.resolvedAt)));

interface RetiringContext {
  review?: { quoteVersionId: string };
  failures?: readonly string[];
  economics?: { versionId?: string; grandfathered?: boolean };
  recovery?: { caseFileId?: string; itemId?: string };
  unsentQuote?: { versionId: string; chosenBy?: string; undeliverable?: boolean };
}

const nobodyFits = (found: UnsentQuoteStanding | null | undefined) =>
  found?.state === 'nobody_fits' && found.version.status === 'draft';

/** The `quote_not_sent` cards the system may close: one Ben pressed Send on, or that can only be closed, is still his. */
const unclaimedQuote = (card: OpenRow) => {
  const held = (card.context as RetiringContext).unsentQuote;
  return card.reason === REASON && held && !held.chosenBy && !held.undeliverable ? held : null;
};

const belowFloorHonoured = (card: OpenRow) => {
  const { economics, failures } = card.context as RetiringContext;
  return card.reason === 'quote_economics' &&
    economics?.grandfathered &&
    economics.versionId &&
    failures?.join() === 'contribution_floor'
    ? economics.versionId
    : null;
};

/** A card for a price check or a day to book that the rules no longer raise. */
async function checkNoLongerRaised(scope: BusinessScope, card: OpenRow): Promise<boolean> {
  if (card.reason === 'check_first') return true;
  if (card.reason === 'quote_review') {
    const { review } = card.context as RetiringContext;
    if (!review) return true;
    // A restarted draft is held for Ben to read and press Send; endReviewHold leaves it held, so its card stays.
    const held = await loadQuoteVersion(scope, review.quoteVersionId);
    if (held && reviewOf(held.pricing)?.reasons.includes('restarted')) return false;
    return !(await heldForTenantsHome(scope, review.quoteVersionId));
  }
  // None of a tenant's days to book is still the operator's.
  return card.reason === 'no_bookable_dates' && !(await isTenantsRepair(scope, card.jobId!));
}

/** The case file and item behind a card for the draft hold the desk no longer places. */
async function unreopenedHold(scope: BusinessScope, card: OpenRow) {
  const { caseFileId, itemId } = (card.context as RetiringContext).recovery ?? {};
  if (card.reason !== 'communication_unresolved_hold' || !caseFileId || !itemId) return null;
  const stored = await loadCaseFile(scope, caseFileId);
  const item = stored?.file.held.find((one) => one.id === itemId);
  return stored && item?.reason === UNREOPENED_DRAFT_HOLD ? { stored, item } : null;
}

/**
 * The open cards the rules no longer raise, found in one read that locks nothing: most cards stay
 * open for days, and a pass runs every minute.
 */
async function retirableCards(scope: BusinessScope, now: Date): Promise<OpenRow[]> {
  const cards = await openRows(scope);
  const standing = await readUnsentQuotes(
    scope,
    cards.flatMap((card) => unclaimedQuote(card)?.versionId ?? []),
    now,
  );
  const found: OpenRow[] = [];
  for (const card of cards) {
    const held = unclaimedQuote(card);
    const retirable =
      card.kind === 'unassigned'
        ? card.reason === 'nobody_to_offer' || card.reason === 'check_first'
        : (await checkNoLongerRaised(scope, card)) ||
          !!belowFloorHonoured(card) ||
          (!!held && nobodyFits(standing.get(held.versionId))) ||
          !!(await unreopenedHold(scope, card));
    if (retirable) found.push(card);
  }
  return found;
}

/**
 * Closes one of `retirableCards`, as the system, doing whatever the rule that replaced it does. It
 * asks again under its own transaction's locks. True when it closed one.
 */
async function retireCard(scope: BusinessScope, card: OpenRow, now: Date): Promise<boolean> {
  const context = card.context as RetiringContext;
  const close = async () =>
    !!(await resolveException(scope, {
      key: card.publicKey,
      resolution: 'cleared',
      by: RETIRED_CARDS_ACTOR,
      at: now,
    }));
  if (card.reason === 'check_first' || card.kind === 'unassigned') return close();
  if (card.reason === 'quote_review') {
    if (context.review) await endReviewHold(scope, context.review.quoteVersionId, now);
    await close();
    return true;
  }
  if (card.reason === 'no_bookable_dates') {
    const versionId = card.publicKey.slice(card.publicKey.indexOf(':') + 1);
    await noteBookableDates(scope, {
      jobId: card.jobId!,
      versionId,
      hasDates: false,
      by: RETIRED_CARDS_ACTOR,
      at: now,
    });
    return true;
  }
  const belowFloor = belowFloorHonoured(card);
  if (belowFloor) {
    await recordHonouredBelowFloor(scope, card.jobId!, belowFloor);
    return close();
  }
  const held = unclaimedQuote(card);
  if (held) return nobodyFits(await readUnsentQuote(scope, held.versionId, now)) && close();
  const hold = await unreopenedHold(scope, card);
  if (!hold) return false;
  const { stored, item } = hold;
  const released = releaseItem(stored.file, item.id, item.approver, UNREOPENED_RELEASE, { now: () => now });
  if (!released.ok) throw new TypeError(released.reason);
  // Saving the released file closes its card.
  await saveCaseFile(scope, stored, { by: RETIRED_CARDS_ACTOR, now });
  return true;
}

const UNREOPENED_RELEASE = 'The draft goes to AI approval with its questions as assumptions.';

/** The follow-on of Handy's price going out on a job nobody holds. */
async function afterSending(scope: BusinessScope, jobId: string, by: Actor, now: Date) {
  const unassigned = await openException(scope, exceptionKey.unassigned(jobId));
  // Sending the price answers a card of the retired offers that the clock has not closed yet.
  if (unassigned && (RETIRED_OFFER_CARD_REASONS.unassigned as readonly string[]).includes(unassigned.reason))
    await resolveException(scope, {
      key: exceptionKey.unassigned(jobId),
      resolution: 'cleared',
      by,
      at: now,
    });
  await resolveException(scope, { key: exceptionKey.visitNeeded(jobId), resolution: 'cleared', by, at: now });
  await openSentJob(scope, jobId, now);
}

/** AI approval of one standing draft. True when its price went out. */
async function sendStandingDraft(scope: BusinessScope, versionId: string, now: Date): Promise<boolean> {
  await endReviewHold(scope, versionId, now);
  const standing = await readUnsentQuote(scope, versionId, now);
  if (!standing || standing.version.status !== 'draft') return false;
  const { version, state } = standing;
  const { jobId } = version;
  if (state === 'nobody_fits') {
    await recordNobodyCouldTake(scope, version, now);
    await tellAvailability(scope, jobId, versionId, 'no_handyman', now);
    return false;
  }
  // A tenant's repair is approved all the same: only its link waits for the days they are in.
  if (state !== 'ready' && state !== 'awaiting_days') return false;
  // Under the contribution floor, and not a price already honoured: its economics card decides it.
  const pricing = version.pricing as { marginCheckPassed?: boolean; economics?: { grandfathered?: boolean } };
  if (pricing.marginCheckPassed === false && pricing.economics?.grandfathered !== true) return false;
  const led = !!(await liveLead(scope, jobId));
  // A draft written before drafts were judged would reach the customer with nothing to book: it is
  // sold as an unsure scope is, checked first.
  if (!led && (await instantPriceOf(scope, jobId)).reason === 'not_judged')
    await judgeInstantPrice(scope, {
      quoteId: version.quoteId,
      jobId,
      scopeVersion: version.scopeVersion,
      modelConfident: false,
      note: null,
      lineConfidences: [],
      openQuestionImpacts: [],
      by: UNSENT_QUOTES,
      attemptKey: `unsent:${version.id}`,
      now,
    });
  if (!(await priceDraft(scope, jobId, version.id, now, undefined, 'unsent_quote_watch'))) return false;
  // No turn of the desk's is under way to ask for them.
  if (state === 'awaiting_days') await tellAvailability(scope, jobId, versionId, 'tenant_days', now);
  if (!led) await afterSending(scope, jobId, UNSENT_QUOTES, now);
  return true;
}

const tellAvailability = (
  scope: BusinessScope,
  jobId: string,
  versionId: string,
  about: QuoteAvailabilityNotice,
  now: Date,
) =>
  enqueueJob(
    scope,
    {
      type: 'quote.tell_availability',
      payload: { jobId, versionId, about },
      dedupeKey: `quote.tell_availability:${about}:${versionId}`,
      runAt: now,
    },
    now,
  );

/**
 * The sent quotes on open jobs whose page last had no day to offer. Never a tenant's repair: none of
 * a tenant's days to book is the operator's card, and a free diary day is not one the tenant gave.
 */
async function quotesWithNoDay(scope: BusinessScope) {
  const rows = await scope.tx
    .select({ type: events.type, versionId: quoteVersions.id, jobId: quotes.jobId })
    .from(events)
    .innerJoin(
      quoteVersions,
      and(eq(quoteVersions.businessId, events.businessId), eq(quoteVersions.id, events.subjectId)),
    )
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .innerJoin(jobs, and(eq(jobs.businessId, quotes.businessId), eq(jobs.id, quotes.jobId)))
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.type, ['quote.no_dates_found', 'quote.dates_found']),
        eq(quoteVersions.status, 'approved'),
        isNull(jobs.closedAt),
        isNull(jobs.tenantPartyId),
        notInArray(jobs.stage, [...ENDED_JOB_STAGES]),
      ),
    )
    .orderBy(asc(events.seq));
  const latest = new Map(rows.map((row) => [row.versionId, row]));
  return [...latest.values()].filter((row) => row.type === 'quote.no_dates_found');
}

/** Re-reads the diaries for one of them: its customer is told there is no day, then once one opens. */
async function recheckDay(scope: BusinessScope, jobId: string, versionId: string, now: Date) {
  const offered = await dayOnOffer(scope, jobId, versionId, now);
  if (offered === null) return false;
  if (!offered) {
    await tellAvailability(scope, jobId, versionId, 'no_day', now);
    return false;
  }
  await noteBookableDates(scope, { jobId, versionId, hasDates: true, by: UNSENT_QUOTES, at: now });
  await tellAvailability(scope, jobId, versionId, 'day_open', now);
  return true;
}

/**
 * One pass over a business's drafts and its open cards. Each card retired and each draft sent has its
 * own transaction, so one that fails stops no other; the failures are thrown once the pass is done.
 * A job whose changed quote already waits for Ben (`outside_guardrails`) is left to that card:
 * deciding that one decides the draft under it.
 */
export async function watchUnsentQuotes(
  db: Database,
  context: BusinessContext,
  { now = new Date() }: { now?: Date } = {},
): Promise<{ retired: number; sent: number; raised: number; cleared: number }> {
  const failures: unknown[] = [];
  const attempt = async (work: (scope: BusinessScope) => Promise<boolean>) => {
    try {
      return await withBusiness(db, context, work);
    } catch (error) {
      failures.push(error);
      return false;
    }
  };
  let retired = 0;
  for (const card of await withBusiness(db, context, (scope) => retirableCards(scope, now)))
    if (await attempt((scope) => retireCard(scope, card, now))) retired += 1;
  const standing = await withBusiness(db, context, async (scope) => {
    const awaitingDecision = new Set(
      (await openRows(scope)).filter((card) => card.kind === 'outside_guardrails').map((card) => card.jobId),
    );
    const rows = await scope.tx
      .select({ versionId: quoteVersions.id, jobId: quotes.jobId, pricing: quoteVersions.pricing })
      .from(quoteVersions)
      .innerJoin(
        quotes,
        and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
      )
      .innerJoin(jobs, and(eq(jobs.businessId, quotes.businessId), eq(jobs.id, quotes.jobId)))
      .where(
        and(
          eq(quoteVersions.businessId, scope.businessId),
          eq(quoteVersions.status, 'draft'),
          lte(quoteVersions.createdAt, new Date(now.getTime() - DRAFT_GRACE_MS)),
          isNull(jobs.closedAt),
          notInArray(jobs.stage, [...ENDED_JOB_STAGES]),
        ),
      )
      .orderBy(asc(quoteVersions.createdAt), asc(quoteVersions.id));
    // A quote made on site that Ben has is his to price: the draft of Handy's own that he did not make stays.
    const withBen = new Set(
      (
        await scope.tx
          .select({ jobId: schema.siteQuotes.jobId })
          .from(schema.siteQuotes)
          .where(
            and(eq(schema.siteQuotes.businessId, scope.businessId), eq(schema.siteQuotes.status, 'with_ben')),
          )
      ).map((row) => row.jobId),
    );
    return rows.filter(
      (row) =>
        !awaitingDecision.has(row.jobId) &&
        !(withBen.has(row.jobId) && !(row.pricing as { manualPreviewKey?: unknown }).manualPreviewKey),
    );
  });
  let sent = 0;
  const failed = new Set<string>();
  for (const draft of standing) {
    const before = failures.length;
    if (await attempt((scope) => sendStandingDraft(scope, draft.versionId, now))) sent += 1;
    if (failures.length > before) failed.add(draft.versionId);
  }
  for (const quote of await withBusiness(db, context, quotesWithNoDay))
    await attempt((scope) => recheckDay(scope, quote.jobId, quote.versionId, now));
  const cards = await withBusiness(db, context, (scope) => cardUnsentQuotes(scope, failed, now));
  if (failures.length) throw new AggregateError(failures, 'some unsent quotes could not be moved on');
  return { retired, sent, ...cards };
}

/** Whether the watch itself will move a quote in this state, now or as handymen join. */
const watchOwns = (found: UnsentQuoteStanding) =>
  found.version.status === 'draft' && ['ready', 'awaiting_days', 'nobody_fits'].includes(found.state);

/** Cards each quote nothing will move, and closes the cards of quotes that have moved on. */
async function cardUnsentQuotes(
  scope: BusinessScope,
  failed: ReadonlySet<string>,
  now: Date,
): Promise<{ raised: number; cleared: number }> {
  const openCards = await openRows(scope);
  const carded = new Set<string>();
  let cleared = 0;
  for (const card of openCards) {
    if (card.kind !== 'held' || card.reason !== REASON) continue;
    const held = (card.context as { unsentQuote?: { versionId: string; chosenBy?: string } }).unsentQuote;
    if (!held) continue;
    carded.add(held.versionId);
    if (await readUnsentQuote(scope, held.versionId, now)) continue;
    const sent = await quoteLinkWasSent(scope, held.versionId);
    const by: Actor = sent && held.chosenBy ? partyActor(held.chosenBy) : UNSENT_QUOTES;
    await resolveException(scope, {
      key: card.publicKey,
      resolution: sent ? 'sent' : 'cleared',
      by,
      at: now,
    });
    cleared += 1;
  }
  const awaitingDecision = new Set(
    openCards.filter((card) => card.kind === 'outside_guardrails').map((card) => card.jobId),
  );
  // The notice that asked a handyman to approve a version is the record that one was asked.
  const asked = await scope.tx
    .select({ payload: queueSchema.queueJobs.payload })
    .from(queueSchema.queueJobs)
    .where(
      and(
        eq(queueSchema.queueJobs.businessId, scope.businessId),
        eq(queueSchema.queueJobs.type, 'handyman.notify'),
        like(queueSchema.queueJobs.dedupeKey, 'handyman.quote_to_approve:%'),
      ),
    );
  const askedOfHandymen = asked.map((row) => (row.payload as { subjectId: string }).subjectId);
  const drafts = await scope.tx
    .select({
      versionId: quoteVersions.id,
      jobId: quotes.jobId,
      createdAt: quoteVersions.createdAt,
    })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        or(
          eq(quoteVersions.status, 'revision'),
          and(
            eq(quoteVersions.status, 'draft'),
            or(
              lte(quoteVersions.createdAt, new Date(now.getTime() - QUOTE_UNSENT_AFTER_HOURS * HOUR)),
              inArray(quoteVersions.id, askedOfHandymen),
            ),
          ),
        ),
      ),
    )
    .orderBy(asc(quoteVersions.createdAt), asc(quoteVersions.id));
  let raised = 0;
  for (const draft of drafts) {
    if (carded.has(draft.versionId) || awaitingDecision.has(draft.jobId)) continue;
    const found = await readUnsentQuote(scope, draft.versionId, now);
    // One whose sending failed in this pass stays unsent: its failure is thrown above this, and
    // its card is how Ben sees the quote.
    if (!found || (watchOwns(found) && !failed.has(draft.versionId))) continue;
    await raiseException(scope, {
      key: exceptionKey.quoteNotSent(draft.versionId),
      kind: 'held',
      reason: REASON,
      jobId: draft.jobId,
      context: {
        unsentQuote: { versionId: draft.versionId, draftedAt: draft.createdAt.toISOString() },
      },
      by: UNSENT_QUOTES,
      at: now,
    });
    raised += 1;
  }
  return { raised, cleared };
}

export type UnsentQuoteSend =
  /** `retry`: it was approved before this press, so its first try at sending is already used. */
  | { outcome: 'approved'; jobId: string; quoteId: string; versionId: string; retry: boolean }
  | { outcome: 'refused'; reason: 'gone' | 'price_held' | Exclude<UnsentQuoteState, 'ready' | 'not_gone'> };

/**
 * Ben's Send. On a job nobody holds the draft goes out as Handy's price, as a new draft does, so the
 * customer's page offers it the same way. On a job a handyman holds, and for a revision, Ben approves
 * it in his own name. An approved version whose link has not gone needs only delivering.
 */
export async function approveUnsentQuote(
  db: Database,
  context: BusinessContext,
  input: { versionId: string; byPartyId: string },
  now: Date = new Date(),
): Promise<UnsentQuoteSend> {
  const first = await withBusiness(db, context, async (scope) => {
    const principal = await loadPrincipal(scope, input.byPartyId);
    if (!principal || !can(principal, 'approvals.decide'))
      throw new PermissionDeniedError(input.byPartyId, 'approvals.decide');
    const found = await readUnsentQuote(scope, input.versionId, now);
    if (!found) return { outcome: 'refused', reason: 'gone' } as const;
    const { version, state } = found;
    if (state !== 'ready' && state !== 'not_gone') return { outcome: 'refused', reason: state } as const;
    const by = partyActor(input.byPartyId);
    await raiseException(scope, {
      key: exceptionKey.quoteNotSent(version.id),
      kind: 'held',
      reason: REASON,
      jobId: version.jobId,
      context: {
        unsentQuote: {
          versionId: version.id,
          draftedAt: version.createdAt.toISOString(),
          chosenBy: input.byPartyId,
        },
      },
      by,
      at: now,
    });
    const approved = {
      outcome: 'approved',
      jobId: version.jobId,
      quoteId: version.quoteId,
      versionId: version.id,
      retry: state === 'not_gone',
    } as const;
    if (state === 'not_gone') return approved;
    if (version.status === 'revision' || (await liveLead(scope, version.jobId)))
      return { ...approved, outcome: 'for_lead' } as const;
    await sendAsHandysPrice(scope, version, input.byPartyId, now);
    return approved;
  });
  if (first.outcome !== 'for_lead') return first;
  // The price writer's own transaction: it keeps the card an economics refusal raises.
  const decision = await approveOrEditQuote(db, context, input, now);
  if (decision.status !== 'approved') return { outcome: 'refused', reason: 'price_held' };
  // On a held job the approval writes a successor that pays whoever holds it; the link is its own.
  return { ...first, versionId: decision.versionId, outcome: 'approved' };
}

async function sendAsHandysPrice(
  scope: BusinessScope,
  version: QuoteVersionView,
  byPartyId: string,
  now: Date,
) {
  const { jobId } = version;
  const by = partyActor(byPartyId);
  // A draft nobody has judged would reach the customer as a guide range with nothing to book. Ben
  // choosing to send its price makes it bookable, as a price he writes himself is.
  if ((await instantPriceOf(scope, jobId)).reason === 'not_judged')
    await overrideInstantPrice(scope, { jobId, instant: true, by }, now);
  // After the override: the fees of an instant price count towards the money line.
  await passUnheldPrice(scope, version.id, byPartyId, now);
  if (!(await sendHandyPrice(scope, version.id, now)))
    throw new StaleQuoteVersionError(version.id, version.status, 'sent');
  await afterSending(scope, jobId, by, now);
}

/** Record on the card that this version's link has no keyed try left, whoever presses Send again. */
export async function noteUndeliverable(
  db: Database,
  context: BusinessContext,
  input: { versionId: string; byPartyId: string },
  now: Date = new Date(),
): Promise<void> {
  await withBusiness(db, context, async (scope) => {
    const key = exceptionKey.quoteNotSent(input.versionId);
    const card = await openException(scope, key);
    if (card?.kind !== 'held' || !card.context.unsentQuote) return;
    await raiseException(scope, {
      key,
      kind: 'held',
      reason: REASON,
      jobId: card.jobId!,
      context: { unsentQuote: { ...card.context.unsentQuote, undeliverable: true } },
      by: partyActor(input.byPartyId),
      at: now,
    });
  });
}

/**
 * Ben's Close: the quote is declined and nothing is sent. The job stays as it is. Where no price is
 * left standing on it, the cards that were waiting for that price close with it. `gone`: it was no
 * longer there to close.
 */
export async function closeUnsentQuote(
  db: Database,
  context: BusinessContext,
  input: { versionId: string; byPartyId: string },
  now: Date = new Date(),
): Promise<'closed' | 'gone'> {
  return withBusiness(db, context, async (scope) => {
    // A price the payer already has cannot be declined as unsent: Close only puts its card away.
    if ((await readUnsentQuote(scope, input.versionId, now))?.state === 'sent_not_their_home') {
      const principal = await loadPrincipal(scope, input.byPartyId);
      if (!principal || !can(principal, 'approvals.decide'))
        throw new PermissionDeniedError(input.byPartyId, 'approvals.decide');
      const key = exceptionKey.quoteNotSent(input.versionId);
      if (!(await openException(scope, key))) return 'gone';
      await resolveException(scope, { key, resolution: 'cleared', by: partyActor(input.byPartyId), at: now });
      return 'closed';
    }
    if (!(await declineUnsentQuote(scope, { ...input, at: now }))) return 'gone';
    const version = (await loadQuoteVersion(scope, input.versionId))!;
    const by = partyActor(input.byPartyId);
    const close = (key: string) => resolveException(scope, { key, resolution: 'declined', by, at: now });
    await close(exceptionKey.quoteNotSent(version.id));
    await close(`quote_economics:${version.id}`);
    const [standing] = await scope.tx
      .select({ id: quoteVersions.id })
      .from(quoteVersions)
      .where(
        and(
          eq(quoteVersions.businessId, scope.businessId),
          eq(quoteVersions.quoteId, version.quoteId),
          eq(quoteVersions.status, 'approved'),
        ),
      );
    if (!standing) {
      await close(exceptionKey.unassigned(version.jobId));
      await close(exceptionKey.quoteWait(version.jobId));
      await close(exceptionKey.visitNeeded(version.jobId));
    }
    return 'closed';
  });
}
