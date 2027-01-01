/**
 * Ben's ring list (HAO-544, part 2): the customers who opened a quote over the ring line, hesitated and
 * have not booked, whom Ben rings once. The list is read from the record by the pure rule in
 * `@handy-os/domain` (`ringState`). It holds nothing and sends nothing; the desk carries on talking to
 * the customer. `raiseRingItems` only puts the moments the rule finds on the record, once per quote
 * version, so the follow-up that offers the call in Ben's place can tell a lapsed ring from one never due.
 */
import { chatSoFar, conversationOf, type ThreadLine } from '@handy-os/comms';
import {
  QUOTE_QUIET_WATCH_DAYS,
  systemActor,
  type Actor,
  type QuoteReach,
  type QuoteRingOutcome,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { ringState, type RingState } from '@handy-os/domain';
import {
  CALLBACK_OWED_DAYS,
  callbackOwedAt,
  hasRung,
  readHouseRules,
  upgradeCaseFile,
  type CaseFile,
} from '@handy-os/desk';
import { optOutBarring } from '@handy-os/identity';
import { callCalendar } from '@handy-os/scheduling';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, min, sql } from 'drizzle-orm';
import { quoteReviewReasons } from './review';
import { loadQuoteVersion } from './quotes';
import { quotePageStepsOf } from './follow-up-record';
import { unbookedQuotesSent } from './quiet-quotes';

const { caseFiles, events, jobs, objectives, quoteLines, quotes, quoteVersions, turns } = schema;

const cutoffOf = (now: Date) => new Date(now.getTime() - QUOTE_QUIET_WATCH_DAYS * 86_400_000);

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
  state: Extract<RingState, { dueAt: Date }>;
}

export interface RingItem extends RingCandidate {
  state: { state: 'due'; dueAt: Date };
}

const ringKey = (type: 'due' | 'closed', versionId: string) => `quote.ring_${type}:${versionId}`;

/** Whether the moment is on the record: `appendEvent` refuses a second with the same key. */
async function recorded(
  scope: BusinessScope,
  type: 'quote.ring_due' | 'quote.ring_closed',
  versionId: string,
) {
  const [row] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(eq(events.businessId, scope.businessId), eq(events.type, type), eq(events.subjectId, versionId)),
    );
  return !!row;
}

/** The versions a ring has fallen due for, on the record. */
async function dueRings(scope: BusinessScope, versionIds: readonly string[]) {
  if (!versionIds.length) return new Set<string>();
  const rows = await scope.tx
    .select({ subjectId: events.subjectId })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote.ring_due'),
        inArray(events.subjectId, [...versionIds]),
      ),
    );
  return new Set(rows.map((row) => row.subjectId));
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

/** Complex as the desk's badge reads it (rule H7): any reason but size, a tenant's home or a restart. */
async function isComplexQuote(scope: BusinessScope, versionId: string): Promise<boolean> {
  const version = await loadQuoteVersion(scope, versionId);
  if (!version) return false;
  return (await quoteReviewReasons(scope, version)).some(
    (reason) => !['over_money_line', 'tenant_home', 'restarted', 'site_quote'].includes(reason),
  );
}

/**
 * The unbooked quotes at or over the ring line whose ring has fallen due or lapsed, and nothing else:
 * only those need the heavier reads. Only a quote opened or Book-tapped within `QUOTE_QUIET_WATCH_DAYS`
 * is read, however long ago its link went, as is one whose customer asked out of hours to be rung later (`CaseFile.callAskedAt`), which bounds the work however old the unbooked quotes grow. A tenant's repair is left out:
 * its landlord has their own reminders and Ben already keeps in touch with them. A customer who has
 * said no to a call or asked not to be rung, or whose ring item is closed, is not due.
 */
export async function ringCandidates(scope: BusinessScope, now: Date): Promise<RingCandidate[]> {
  const { ringLinePence } = await readHouseRules(scope);
  if (ringLinePence <= 0) return [];
  // A ring falls due from the customer's first open or Book tap and lapses a day on, so only a quote
  // with one of those in the watch window can have a ring to show, however long ago its link went.
  const active = await scope.tx
    .selectDistinct({ versionId: events.subjectId })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote_page.interaction'),
        inArray(sql`${events.payload}->>'name'`, ['quote_opened', 'book_tapped']),
        gte(events.occurredAt, cutoffOf(now)),
      ),
    );
  // A customer who asked out of hours to be rung later has a ring to show without having opened anything.
  const cutoff = cutoffOf(now);
  const askedJobs = await scope.tx
    .select({ jobId: caseFiles.jobId })
    .from(caseFiles)
    .where(
      and(
        eq(caseFiles.businessId, scope.businessId),
        isNotNull(caseFiles.jobId),
        gte(sql`${caseFiles.record}->>'callAskedAt'`, cutoff.toISOString()),
      ),
    );
  const askedVersions = askedJobs.length
    ? await scope.tx
        .select({ versionId: quoteVersions.id })
        .from(quoteVersions)
        .innerJoin(
          quotes,
          and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
        )
        .where(
          and(
            eq(quoteVersions.businessId, scope.businessId),
            inArray(
              quotes.jobId,
              askedJobs.map((row) => row.jobId as string),
            ),
          ),
        )
    : [];
  const unbooked = await unbookedQuotesSent(scope, {
    from: new Date(0),
    until: new Date(now.getTime() + 1),
    only: [...new Set([...active, ...askedVersions].map((row) => row.versionId))],
  });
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
        isNull(jobs.tenantPartyId),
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
    if (!fact) continue;
    const complex = fact.totalPence < ringLinePence && (await isComplexQuote(scope, quote.versionId));
    if (fact.totalPence < ringLinePence && !complex) continue;
    const { firstOpenedAt, bookTappedAt } = await quotePageStepsOf(scope, quote.versionId);
    const files = (
      await scope.tx
        .select({ record: caseFiles.record })
        .from(caseFiles)
        .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.jobId, quote.jobId)))
    ).map((row) => upgradeCaseFile(row.record as unknown as CaseFile));
    const askedAt = files
      .map((file) => (file.callAskedAt ? new Date(file.callAskedAt) : null))
      .reduce<Date | null>((latest, at) => (at && (!latest || at > latest) ? at : latest), null);
    const early = ringState(
      {
        totalPence: fact.totalPence,
        ringLinePence,
        complex,
        firstOpenedAt,
        bookTappedAt,
        askedAt,
        settled: closed.has(quote.versionId),
        now,
      },
      callCalendar,
    );
    if (early.state !== 'due' && early.state !== 'lapsed') continue;
    // A declined offer is not a no: the desk also marks it when they carried on in text or asked for a call at another time.
    const noCall =
      files.some(
        (file) =>
          file.callOffer?.refused ||
          file.parties.some((party) => party.personId === quote.customerPartyId && party.prefersText),
      ) || !!(await optOutBarring(scope, quote.customerPartyId, 'service_reply', { channel: 'call' }));
    if (noCall) continue;
    out.push({
      jobId: quote.jobId,
      versionId: quote.versionId,
      customerPartyId: quote.customerPartyId,
      conversationId: (await conversationOf(scope, quote.customerPartyId))?.conversationId ?? null,
      title: fact.title,
      totalPence: fact.totalPence,
      reach: quote.reach,
      quotedAt: quote.sentAt,
      firstOpenedAt,
      bookTappedAt,
      spoke: files.some((file) =>
        file.parties.some((party) => party.personId === quote.customerPartyId && hasRung(file, party)),
      ),
      state: early,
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
 * unrung to the end of the next call-hours day after the Book tap or first open. Safe to run as often as the worker likes.
 */
export async function raiseRingItems(scope: BusinessScope, now: Date): Promise<void> {
  for (const candidate of await ringCandidates(scope, now)) {
    const { state } = candidate;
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
      // Only a ring that was on the record as due lapses: a clock that never saw it fall due, or a big
      // quote from before rings existed, leaves nothing for the desk's follow-up to read.
      if (!(await recorded(scope, 'quote.ring_due', candidate.versionId))) continue;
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
 * The week's quotes at or over the ring line: those a ring fell due for, by whether Ben rang, and the
 * rest, no ring having been due (they paid at once or never hesitated), with how many of each were paid. A
 * job counts once however many versions its quote had: rung when any version was rung, paid when any
 * was paid, so a quote Ben rang, changed and the customer then paid reads as rung and paid.
 */
export async function ringWeek(scope: BusinessScope, window: { start: Date; end: Date }) {
  const { ringLinePence } = await readHouseRules(scope);
  const empty = { quotes: 0, paid: 0 };
  const result = {
    linePence: ringLinePence,
    rung: { ...empty },
    notRung: { ...empty },
    rest: { ...empty },
  };
  if (ringLinePence <= 0) return result;
  // A job belongs to the week its first quote at the line was approved; all its versions are read.
  const firstApproved = min(quoteVersions.approvedAt);
  const weekJobs = (
    await scope.tx
      .select({ jobId: quotes.jobId })
      .from(quoteVersions)
      .innerJoin(
        quotes,
        and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
      )
      .where(
        and(
          eq(quoteVersions.businessId, scope.businessId),
          gte(quoteVersions.totalPence, ringLinePence),
          isNotNull(quoteVersions.approvedAt),
        ),
      )
      .groupBy(quotes.jobId)
      .having(and(gte(firstApproved, window.start), lt(firstApproved, window.end)))
  ).map((row) => row.jobId);
  const versions = weekJobs.length
    ? await scope.tx
        .select({ id: quoteVersions.id, jobId: quotes.jobId })
        .from(quoteVersions)
        .innerJoin(
          quotes,
          and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
        )
        .where(and(eq(quoteVersions.businessId, scope.businessId), inArray(quotes.jobId, weekJobs)))
    : [];
  const closed = await closedRings(
    scope,
    versions.map((version) => version.id),
  );
  const due = await dueRings(
    scope,
    versions.map((version) => version.id),
  );
  const byJob = new Map<string, { due: boolean; rung: boolean; paid: boolean }>();
  for (const { id, jobId } of versions) {
    const job = byJob.get(jobId) ?? { due: false, rung: false, paid: false };
    job.rung ||= closed.get(id) === 'rung';
    job.due ||= job.rung || due.has(id);
    job.paid ||= (await quotePageStepsOf(scope, id)).names.has('paid');
    byJob.set(jobId, job);
  }
  for (const { due: wasDue, rung, paid } of byJob.values()) {
    const group = !wasDue ? result.rest : rung ? result.rung : result.notRung;
    group.quotes += 1;
    if (paid) group.paid += 1;
  }
  return result;
}

/** What Ben needs on a ring item to pick up where the customer left off. */
export interface RingContext {
  /** What the quote prices, line by line. */
  lines: string[];
  /** The chat so far, oldest first. */
  chat: ThreadLine[];
  /** The summary of the customer's latest call, when it has one. */
  call: string | null;
}

/** The quote's lines, the chat and the latest call's summary for one ring item. */
export async function ringContext(
  scope: BusinessScope,
  item: Pick<RingCandidate, 'versionId' | 'conversationId'>,
  now: Date,
): Promise<RingContext> {
  const lines = await scope.tx
    .select({ description: quoteLines.description })
    .from(quoteLines)
    .where(
      and(
        eq(quoteLines.businessId, scope.businessId),
        eq(quoteLines.quoteVersionId, item.versionId),
        eq(quoteLines.spare, false),
      ),
    )
    .orderBy(asc(quoteLines.position));
  let call: string | null = null;
  if (item.conversationId) {
    const [latest] = await scope.tx
      .select({ summary: turns.callSummary })
      .from(turns)
      .where(
        and(
          eq(turns.businessId, scope.businessId),
          eq(turns.conversationId, item.conversationId),
          eq(turns.channel, 'call'),
          isNotNull(turns.callSummary),
        ),
      )
      .orderBy(desc(turns.occurredAt))
      .limit(1);
    call = latest?.summary ?? null;
  }
  return {
    lines: lines.map((line) => line.description),
    chat: item.conversationId ? await chatSoFar(scope, item.conversationId, now) : [],
    call,
  };
}

/** A customer owed a call back who has no quote on the ring line's terms: a missed or unplaced call, or a call asked for when none could ring. */
export interface OwedCallback {
  conversationId: string;
  jobId: string | null;
  customerPartyId: string;
  /** The customer's first name or the number they wrote from; never empty. */
  who: string;
  owedAt: Date;
  /** The summary of the customer's latest call, when it has one. */
  call: string | null;
  chat: ThreadLine[];
}

/**
 * Who Ben owes a ring, the longest-waiting first (HAO-952 part 7). A callback is owed from the moment a
 * call they asked for went untaken (or they asked for one when none could ring) until a call connects;
 * a customer who said no to calls, asked for text only or opted out is never listed, and one nobody rang is
 * dropped after `CALLBACK_OWED_DAYS` so the list never fills with old misses. Ben rings from the row's own
 * button; the call that connects is what clears it, so there is nothing to close.
 */
export async function callbackList(scope: BusinessScope, now: Date): Promise<OwedCallback[]> {
  const cutoff = new Date(now.getTime() - CALLBACK_OWED_DAYS * 86_400_000);
  const rows = await scope.tx
    .select({ record: caseFiles.record, conversationId: caseFiles.conversationId, jobId: caseFiles.jobId })
    .from(caseFiles)
    .where(
      and(
        eq(caseFiles.businessId, scope.businessId),
        isNotNull(sql`${caseFiles.record}->>'callbackOwedAt'`),
        gte(sql`${caseFiles.record}->>'callbackOwedAt'`, cutoff.toISOString()),
      ),
    );
  const out: OwedCallback[] = [];
  for (const row of rows) {
    const file = upgradeCaseFile(row.record as unknown as CaseFile);
    const owed = callbackOwedAt(file);
    if (!owed) continue;
    const customer = file.parties.find((party) => party.role !== 'internal');
    if (!customer || customer.prefersText || file.callOffer?.refused) continue;
    if (await optOutBarring(scope, customer.personId, 'service_reply', { channel: 'call' })) continue;
    const summary = await scope.tx
      .select({ summary: turns.callSummary })
      .from(turns)
      .where(
        and(
          eq(turns.businessId, scope.businessId),
          eq(turns.conversationId, row.conversationId),
          eq(turns.channel, 'call'),
          isNotNull(turns.callSummary),
        ),
      )
      .orderBy(desc(turns.occurredAt))
      .limit(1);
    out.push({
      conversationId: row.conversationId,
      jobId: row.jobId,
      customerPartyId: customer.personId,
      who: customer.name?.trim() || 'A caller',
      owedAt: new Date(owed),
      call: summary[0]?.summary ?? null,
      chat: await chatSoFar(scope, row.conversationId, now),
    });
  }
  return out.sort(
    (a, b) => a.owedAt.getTime() - b.owedAt.getTime() || a.conversationId.localeCompare(b.conversationId),
  );
}
