/**
 * A QUOTE NEVER SENT: a draft that has stood past `QUOTE_UNSENT_AFTER_HOURS` goes on Ben's queue,
 * and he sends it or closes it. Nothing here sends one by itself.
 *
 * Handymen price no quote, so a draft or revision once put to one to approve goes on the queue at
 * once: nobody else is looking at it. A revision is only ever one of those.
 *
 * A draft is sent, or put to somebody, only as it is written, so one left behind then is never looked
 * at again. The watch reads the quotes themselves, so it finds such a draft whatever left it behind.
 * A price held for its check is left to that card, which offers no Close; Ben's Send of a big or
 * complex draft that was never held is its check.
 *
 *   watchUnsentQuotes    raises one `quote_not_sent` card for each such quote, and closes a card whose
 *                        quote has since been sent, closed or replaced. A sent tenant's repair price
 *                        keeps its card while the home is no longer the payer's
 *   readUnsentQuote      where a card's quote stands now (`UNSENT_QUOTE_STATES`)
 *   readUnsentQuotes     the same for a screen's cards at once, locking nothing
 *   approveUnsentQuote   Ben's Send, up to the approved version; the caller delivers its link
 *   noteUndeliverable    the card then offers only Close: every keyed try a press can make is used
 *   closeUnsentQuote     Ben's Close: the quote is declined and nothing is sent. A price already sent
 *                        stands; only its card closes
 */
import {
  RETIRED_OFFER_CARD_REASONS,
  exceptionKey,
  partyActor,
  QUOTE_UNSENT_AFTER_HOURS,
  systemActor,
  type Actor,
  type UnsentQuoteState,
} from '@handy-os/contracts';
import { ENDED_JOB_STAGES } from '@handy-os/comms';
import {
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
  openException,
  pendingQuoteInputs,
  raiseException,
  resolveException,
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
  instantPriceOf,
  loadQuoteVersion,
  loadQuoteVersions,
  overrideInstantPrice,
  passUnheldPrice,
  quoteLinkWasSent,
  quoteLinksWereSent,
  sendHandyPrice,
  StaleQuoteVersionError,
  type QuoteVersionView,
} from '@handy-os/quoting';
import { eligibleForJob } from '@handy-os/scheduling';
import { and, asc, eq, inArray, isNull, like, lte, or } from 'drizzle-orm';
import { liveLead, liveLeads } from './assignments';
import { openSentJob } from './picks';

const { checkouts, exceptions, jobs, quotes, quoteVersions } = schema;

/** Who raises the card, and closes it when its quote moved on without Ben. */
export const UNSENT_QUOTES = systemActor('unsent_quotes');
const REASON = 'quote_not_sent';
const HOUR = 60 * 60_000;
const ENDED: readonly string[] = ENDED_JOB_STAGES;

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
  if (job.tenantPartyId && !job.tenantDays?.length) return 'awaiting_days';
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

/**
 * One pass over a business's drafts and its open cards. A job whose changed quote already waits for
 * Ben (`outside_guardrails`) gets no second card: deciding that one decides the draft under it.
 */
export async function watchUnsentQuotes(
  db: Database,
  context: BusinessContext,
  { now = new Date() }: { now?: Date } = {},
): Promise<{ raised: number; cleared: number }> {
  return withBusiness(db, context, async (scope) => {
    const openCards = await scope.tx
      .select({
        key: exceptions.publicKey,
        kind: exceptions.kind,
        reason: exceptions.reason,
        jobId: exceptions.jobId,
        context: exceptions.context,
      })
      .from(exceptions)
      .where(and(eq(exceptions.businessId, scope.businessId), isNull(exceptions.resolvedAt)));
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
      await resolveException(scope, { key: card.key, resolution: sent ? 'sent' : 'cleared', by, at: now });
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
        pricing: quoteVersions.pricing,
        status: quoteVersions.status,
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
      if (awaitsRelease({ status: draft.status, pricing: draft.pricing })) continue;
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
  });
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
