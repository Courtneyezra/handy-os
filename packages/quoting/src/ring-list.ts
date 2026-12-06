/**
 * Ben's ring list (HAO-544, part 2): the customers who opened a quote over the ring line, hesitated and
 * have not booked, whom Ben rings once. The list is read from the record by the pure rule in
 * `@handy-os/domain` (`ringState`). It holds nothing and sends nothing; the desk carries on talking to
 * the customer. `raiseRingItems` only puts the moments the rule finds on the record, once per quote
 * version, so the follow-up that offers the call in Ben's place can tell a lapsed ring from one never due.
 */
import { conversationOf } from '@handy-os/comms';
import { systemActor, type Actor, type QuoteReach, type QuoteRingOutcome } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { ringState, type RingState } from '@handy-os/domain';
import { hasRung, readHouseRules, upgradeCaseFile, type CaseFile } from '@handy-os/desk';
import { optOutsOfParty } from '@handy-os/identity';
import { callCalendar } from '@handy-os/scheduling';
import { and, asc, eq, gte, inArray, lt } from 'drizzle-orm';
import { quotePageStepsOf, quoteReachOf } from './follow-up-record';
import { unbookedQuotesSent } from './quiet-quotes';

const { caseFiles, events, jobs, objectives, quotes, quoteVersions } = schema;

/** One unbooked quote the ring line applies to, with what the rule and Ben's item need of it. */
export interface RingCandidate {
  jobId: string;
  versionId: string;
  customerPartyId: string;
  conversationId: string | null;
  title: string;
  totalPence: number;
  reach: QuoteReach;
  quotedAt: Date;
  firstOpenedAt: Date | null;
  bookTappedAt: Date | null;
  /** They have already spoken to a person on the phone: Ben picks up from that call. */
  spoke: boolean;
  state: RingState;
}

export interface RingItem extends RingCandidate {
  state: { state: 'due'; dueAt: Date };
}

const ringKey = (type: 'due' | 'closed', versionId: string) => `quote.ring_${type}:${versionId}`;

/** When each step of the version was first taken: the page records each one once. */
async function stepTimes(scope: BusinessScope, versionId: string) {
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
  const at = (name: string) => rows.find((row) => (row.payload as { name?: string }).name === name)?.at ?? null;
  return { firstOpenedAt: at('quote_opened'), bookTappedAt: at('book_tapped') };
}

/** Whether the moment is on the record: `appendEvent` refuses a second with the same key. */
async function recorded(scope: BusinessScope, type: 'quote.ring_due' | 'quote.ring_closed', versionId: string) {
  const [row] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, type),
        eq(events.subjectId, versionId),
      ),
    );
  return !!row;
}

/** The versions whose ring item has ended, with how. */
async function closedRings(scope: BusinessScope, versionIds: readonly string[]) {
  if (!versionIds.length) return new Map<string, QuoteRingOutcome>();
  const rows = await scope.tx
    .select({ subjectId: events.subjectId, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote.ring_closed'),
        inArray(events.subjectId, [...versionIds]),
      ),
    );
  return new Map(rows.map((row) => [row.subjectId, (row.payload as { outcome: QuoteRingOutcome }).outcome]));
}

/**
 * The unbooked quotes at or over the ring line, each with the rule's reading of it now. A quote whose
 * ring item has ended, or whose customer has said no to a call or asked not to be rung, reads `off`.
 */
export async function ringCandidates(scope: BusinessScope, now: Date): Promise<RingCandidate[]> {
  const { ringLinePence } = await readHouseRules(scope);
  if (ringLinePence <= 0) return [];
  const unbooked = await unbookedQuotesSent(scope, { from: new Date(0), until: new Date(now.getTime() + 1) });
  if (!unbooked.length) return [];
  const rows = await scope.tx
    .select({
      versionId: quoteVersions.id,
      totalPence: quoteVersions.totalPence,
      title: objectives.title,
    })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .innerJoin(jobs, and(eq(jobs.businessId, quotes.businessId), eq(jobs.id, quotes.jobId)))
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        inArray(
          quoteVersions.id,
          unbooked.map((quote) => quote.versionId),
        ),
      ),
    );
  const facts = new Map(rows.map((row) => [row.versionId, row]));
  const closed = await closedRings(
    scope,
    unbooked.map((quote) => quote.versionId),
  );
  const out: RingCandidate[] = [];
  for (const quote of unbooked) {
    const fact = facts.get(quote.versionId);
    if (!fact || fact.totalPence < ringLinePence) continue;
    const steps = await stepTimes(scope, quote.versionId);
    const files = (
      await scope.tx
        .select({ record: caseFiles.record })
        .from(caseFiles)
        .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.jobId, quote.jobId)))
    ).map((row) => upgradeCaseFile(row.record as unknown as CaseFile));
    const noCall =
      files.some((file) => file.callOffer?.state === 'declined') ||
      (await optOutsOfParty(scope, quote.customerPartyId)).some((optOut) => optOut.scope === 'call');
    const spoke = files.some((file) =>
      file.parties.some((party) => party.role === 'customer' && hasRung(file, party)),
    );
    out.push({
      jobId: quote.jobId,
      versionId: quote.versionId,
      customerPartyId: quote.customerPartyId,
      conversationId: (await conversationOf(scope, quote.customerPartyId))?.conversationId ?? null,
      title: fact.title,
      totalPence: fact.totalPence,
      reach: quoteReachOf((await quotePageStepsOf(scope, quote.versionId)).names),
      quotedAt: quote.sentAt,
      ...steps,
      spoke,
      state: ringState(
        {
          totalPence: fact.totalPence,
          ringLinePence,
          ...steps,
          settled: noCall || closed.has(quote.versionId),
          now,
        },
        callCalendar,
      ),
    });
  }
  return out;
}

/** Who Ben is to ring now, the longest-waiting first. */
export async function ringList(scope: BusinessScope, now: Date): Promise<RingItem[]> {
  return (await ringCandidates(scope, now))
    .filter((candidate): candidate is RingItem => candidate.state.state === 'due')
    .sort((a, b) => a.state.dueAt.getTime() - b.state.dueAt.getTime() || a.jobId.localeCompare(b.jobId));
}

/**
 * Puts what the rule finds on the record, once per quote version: a ring falling due, and a ring left
 * unrung to the end of its call-hours day. Safe to run as often as the worker likes.
 */
export async function raiseRingItems(scope: BusinessScope, now: Date): Promise<void> {
  for (const candidate of await ringCandidates(scope, now)) {
    const { state } = candidate;
    if (state.state !== 'due' && state.state !== 'lapsed') continue;
    const base = { jobId: candidate.jobId, quoteVersionId: candidate.versionId };
    if (state.state === 'due') {
      if (await recorded(scope, 'quote.ring_due', candidate.versionId)) continue;
      await appendEvent(scope, {
        type: 'quote.ring_due',
        actor: systemActor('ring_list'),
        subjectId: candidate.versionId,
        payload: base,
        idempotencyKey: ringKey('due', candidate.versionId),
        occurredAt: now,
        jobId: candidate.jobId,
      });
    } else {
      await appendEvent(scope, {
        type: 'quote.ring_closed',
        actor: systemActor('ring_list'),
        subjectId: candidate.versionId,
        payload: { ...base, outcome: 'lapsed' },
        idempotencyKey: ringKey('closed', candidate.versionId),
        occurredAt: now,
        jobId: candidate.jobId,
      });
    }
  }
}

/** Ben's answer on a ring item: he rang, or there is no need. Recorded once per quote version. */
export async function closeRingItem(
  scope: BusinessScope,
  input: { versionId: string; outcome: Exclude<QuoteRingOutcome, 'lapsed'>; by: Actor },
  now: Date,
): Promise<'closed' | 'not_found'> {
  const [version] = await scope.tx
    .select({ jobId: quotes.jobId })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, input.versionId)));
  if (!version) return 'not_found';
  // The first answer stands: Ben answering twice, or the clock having lapsed it, records nothing more.
  if (await recorded(scope, 'quote.ring_closed', input.versionId)) return 'closed';
  await appendEvent(scope, {
    type: 'quote.ring_closed',
    actor: input.by,
    subjectId: input.versionId,
    payload: { jobId: version.jobId, quoteVersionId: input.versionId, outcome: input.outcome },
    idempotencyKey: ringKey('closed', input.versionId),
    occurredAt: now,
    jobId: version.jobId,
  });
  return 'closed';
}

/**
 * The week's quotes at or over the ring line, by whether Ben rang, and how many of each were paid.
 * Counted from the quotes approved in the window.
 */
export async function ringWeek(scope: BusinessScope, window: { start: Date; end: Date }) {
  const { ringLinePence } = await readHouseRules(scope);
  const empty = { quotes: 0, paid: 0 };
  const result = { linePence: ringLinePence, rung: { ...empty }, notRung: { ...empty } };
  if (ringLinePence <= 0) return result;
  const versions = await scope.tx
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        gte(quoteVersions.totalPence, ringLinePence),
        gte(quoteVersions.approvedAt, window.start),
        lt(quoteVersions.approvedAt, window.end),
      ),
    );
  const closed = await closedRings(
    scope,
    versions.map((version) => version.id),
  );
  for (const { id } of versions) {
    const group = closed.get(id) === 'rung' ? result.rung : result.notRung;
    group.quotes += 1;
    if ((await quotePageStepsOf(scope, id)).names.has('paid')) group.paid += 1;
  }
  return result;
}
