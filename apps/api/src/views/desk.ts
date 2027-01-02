/**
 * The desk's reads: the exceptions queue and the list of active and finished jobs.
 *
 * The queue is the exceptions table. A lane raises into it, including the checkout lane when money
 * books nothing, a paid job has no date, or a later quote replaces the one the customer paid for.
 * Extra sources are for a test that wants to add a card, or to prove a broken read fails the
 * request. Nothing here decides anything.
 */
import { chatSoFar, inboundDocumentIds, readHeldTurn, whichJobHolds } from '@handy-os/comms';
import {
  type FoundWorkBenReason,
  ENVELOPE_BREACH_KINDS,
  EXCEPTION_URGENCY,
  exceptionKey,
  isUuid,
  type CompletionCard,
  ROLES,
  roleGrants,
  UNASSIGNED_REASONS,
  type DeskJobsView,
  type EnvelopeBreachKind,
  type ExceptionItem,
  type ExceptionsView,
  type HeldTurnView,
  type JobCard,
  type OfferTrail,
  type UnassignedException,
  type UnassignedReason,
  type HeldException,
} from '@handy-os/contracts';
import { jobInvolves, schema, type BusinessScope } from '@handy-os/db';
import {
  addressLine,
  addressesOfParty,
  can,
  findPartyByAddress,
  parseAddress,
  optOutBarring,
  phonesOfParties,
  type Principal,
} from '@handy-os/identity';
import {
  completionHolds,
  listOpenExceptions,
  readCommunicationRecovery,
  readRefundLimit,
  refundedOnJob,
  refundOut,
  WHICH_JOB_QUESTION_START,
  upgradeCaseFile,
  type CaseFile,
  type OpenException,
} from '@handy-os/desk';
import {
  dearestPickPence,
  instantFastTrackPrice,
  keepAnEyeOf,
  loadCurrentQuoteVersions,
  landlordQuoteOf,
  loadQuoteVersion,
} from '@handy-os/quoting';
import { accountBalance, invoiceBalance, paidAndNotRefunded } from '@handy-os/money';
import { and, count, desc, eq, inArray, isNotNull, isNull, like, lt, max, ne, sql } from 'drizzle-orm';
import {
  foundWorkForOperator,
  isTreeJob,
  paidTwice,
  readUnsentQuotes,
  signDocumentRead,
  type FoundWorkForOperator,
  type ObjectStore,
} from '@handy-os/orchestration';
import { absoluteObjectUrl } from '../object-url';
import { openQuestionsOf } from './quotes';
import { speedToLead } from './speed-to-lead';
import { loadJobs, OPEN_STAGES } from './jobs';
import { loadOfferTrails } from './offers';

const {
  assignments,
  bookings,
  conversations,
  documents,
  jobs,
  parties,
  payouts,
  quoteLines,
  roleAssignments,
  jobCompletions,
  invoices,
  homeVisits,
  landlords,
} = schema;

/** One extra reason a job can need a person, read for one business. The table is always read too. */
export type ExceptionSource = (scope: BusinessScope, now: Date) => Promise<ExceptionItem[]>;

const isUnassignedReason = (reason: string): reason is UnassignedReason =>
  (UNASSIGNED_REASONS as readonly string[]).includes(reason);

const isBreachKind = (reason: string): reason is EnvelopeBreachKind =>
  (ENVELOPE_BREACH_KINDS as readonly string[]).includes(reason);

type Handyman = UnassignedException['handymen'][number];

/** Everyone who may be offered work in this business now, by name. */
export async function loadHandymen(scope: BusinessScope): Promise<Handyman[]> {
  const rows = await scope.tx
    .selectDistinct({ partyId: parties.id, name: parties.displayName })
    .from(roleAssignments)
    .innerJoin(
      parties,
      and(eq(parties.businessId, roleAssignments.businessId), eq(parties.id, roleAssignments.partyId)),
    )
    .where(
      and(
        eq(roleAssignments.businessId, scope.businessId),
        isNull(roleAssignments.revokedAt),
        inArray(
          roleAssignments.role,
          ROLES.filter((role) => roleGrants(role, 'offers.respond')),
        ),
        isNull(parties.mergedIntoPartyId),
      ),
    );
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.partyId.localeCompare(b.partyId));
}

/** The customer, and their name, on each conversation a card with no job yet is about. */
async function conversationCustomers(
  scope: BusinessScope,
  conversationIds: string[],
): Promise<Map<string, { name: string; partyId: string }>> {
  if (!conversationIds.length) return new Map();
  const rows = await scope.tx
    .select({ id: conversations.id, name: parties.displayName, partyId: parties.id })
    .from(conversations)
    .innerJoin(
      parties,
      and(eq(parties.businessId, conversations.businessId), eq(parties.id, conversations.partyId)),
    )
    .where(
      and(
        eq(conversations.businessId, scope.businessId),
        inArray(conversations.id, [...new Set(conversationIds)]),
      ),
    );
  return new Map(rows.map((row) => [row.id, { name: row.name, partyId: row.partyId }]));
}

/** An either-or option says so on Ben's cards, as on the handyman's screen: no total adds it. */
const namedOnCard = ({ description, spare }: { description: string; spare: boolean }) =>
  spare ? `Or: ${description}` : description;

/** Open rows of the exceptions table, as the cards Ben's screen reads. */
export const storedExceptions: ExceptionSource = async (scope, now) => {
  const open = await listOpenExceptions(scope);
  const leadFlags = open.filter((row) => row.kind === 'held' && row.reason === 'lead_flag');
  const flagConversations = leadFlags.flatMap((row) => (row.conversationId ? [row.conversationId] : []));
  const flagFiles = flagConversations.length
    ? await scope.tx
        .select()
        .from(schema.caseFiles)
        .where(
          and(
            eq(schema.caseFiles.businessId, scope.businessId),
            inArray(schema.caseFiles.conversationId, flagConversations),
            isNull(schema.caseFiles.redactedAt),
          ),
        )
    : [];
  const leadFlagNotes = new Map<string, string[]>();
  for (const row of leadFlags) {
    const notes = flagFiles
      .filter((file) => file.conversationId === row.conversationId)
      .flatMap((file) => upgradeCaseFile(file.record as unknown as CaseFile).facts)
      .filter(
        (fact) =>
          fact.key === 'ben_notified:lead_flag' &&
          fact.source.kind === 'thread' &&
          exceptionKey.leadFlag(fact.source.turnId) === row.key,
      )
      .map((fact) => fact.value);
    if (notes.length) leadFlagNotes.set(row.key, notes);
  }
  const recoveries = new Map<string, Awaited<ReturnType<typeof readCommunicationRecovery>>>();
  for (const row of open)
    if (row.kind === 'held' && row.context.recovery) {
      const recovery = await readCommunicationRecovery(scope, row);
      if (
        recovery &&
        (await optOutBarring(scope, recovery.customerPartyId, 'service_reply', { respectsEveryOptOut: true }))
      )
        recovery.contactStopped = true;
      recoveries.set(row.key, recovery);
    }
  const callTasks = new Map<string, NonNullable<Extract<ExceptionItem, { kind: 'held' }>['callTask']>>();
  for (const row of open) {
    if (row.kind !== 'held' || !row.context.callTask || !row.conversationId) continue;
    const [conversation] = await scope.tx
      .select()
      .from(conversations)
      .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, row.conversationId)));
    if (!conversation) continue;
    const firstTurnId = row.context.callTask.firstTurnId;
    const turnIds = row.context.callTask.turnIds ?? (firstTurnId ? [firstTurnId] : []);
    const turns = turnIds.length
      ? await scope.tx
          .select()
          .from(schema.turns)
          .where(
            and(
              eq(schema.turns.businessId, scope.businessId),
              eq(schema.turns.conversationId, conversation.id),
              inArray(schema.turns.id, turnIds),
              eq(schema.turns.direction, 'inbound'),
            ),
          )
      : [];
    callTasks.set(row.key, {
      ...row.context.callTask,
      conversationId: conversation.id,
      customerPartyId: conversation.partyId,
      contact: (await addressesOfParty(scope, conversation.partyId)).map(({ kind, value }) => ({
        kind,
        value,
      })),
      message: [...turns]
        .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
        .map((turn) => turn.body)
        .join('\n\n'),
      media: [...new Set(turns.flatMap((turn) => inboundDocumentIds(turn.media)))].map((documentId) => ({
        documentId,
        url: null,
      })),
    });
  }
  const nightVideos = new Map<string, { documentId: string; url: null }>();
  for (const row of open)
    if (row.kind === 'held' && row.context.nightVisitVideoId)
      nightVideos.set(row.key, { documentId: row.context.nightVisitVideoId, url: null });
  // A quote made on site: the handyman's typed note, which is all Ben has to price or read it by.
  const siteNotes = new Map<string, string>();
  for (const row of open) {
    if (row.kind !== 'held' || !row.reason.startsWith('site_quote_') || !row.jobId) continue;
    const [note] = await scope.tx
      .select({ description: schema.siteQuotes.description })
      .from(schema.siteQuotes)
      .where(and(eq(schema.siteQuotes.businessId, scope.businessId), eq(schema.siteQuotes.jobId, row.jobId)));
    if (note?.description) siteNotes.set(row.key, note.description);
  }
  // A call card's words: the turn it names, else the conversation's latest call (a withheld caller's own).
  const callWords = new Map<string, string>();
  for (const row of open) {
    if (row.kind !== 'held' || !['withheld_call', 'call_on_handyman_job'].includes(row.reason)) continue;
    const [call] = await scope.tx
      .select({ body: schema.turns.body })
      .from(schema.turns)
      .where(
        and(
          eq(schema.turns.businessId, scope.businessId),
          eq(schema.turns.channel, 'call'),
          eq(schema.turns.direction, 'inbound'),
          isNull(schema.turns.redactedAt),
          row.context.callTurnId
            ? eq(schema.turns.id, row.context.callTurnId)
            : row.conversationId
              ? eq(schema.turns.conversationId, row.conversationId)
              : sql`false`,
        ),
      )
      .orderBy(desc(schema.turns.occurredAt))
      .limit(1);
    if (call?.body.trim()) callWords.set(row.key, call.body);
  }
  // A call-thread card's chat: what had been written when its call started.
  const callThreads = new Map<string, Awaited<ReturnType<typeof chatSoFar>>>();
  for (const row of open) {
    if (row.kind !== 'held' || row.reason !== 'call_thread' || !row.conversationId) continue;
    callThreads.set(row.key, await chatSoFar(scope, row.conversationId, row.raisedAt));
  }
  // Where scoping took the staff-call route, the one gap the quote gate named: beside the chat, for whoever rings.
  const callGaps = new Map<string, { key: string; detail: string }>();
  for (const row of open) {
    if (row.kind !== 'held' || row.reason !== 'call_thread' || !row.conversationId) continue;
    const [file] = await scope.tx
      .select({
        gap: sql<{ key: string; detail: string } | null>`${schema.caseFiles.record}->'scopingCall'->'gap'`,
      })
      .from(schema.caseFiles)
      .where(
        and(
          eq(schema.caseFiles.businessId, scope.businessId),
          eq(schema.caseFiles.conversationId, row.conversationId),
        ),
      )
      .limit(1);
    if (file?.gap) callGaps.set(row.key, file.gap);
  }
  // A call-thread card whose call still waits for Ready offers Ring me now.
  const callWaiting = new Map<string, { bridgeId: string }>();
  for (const row of open) {
    if (row.kind !== 'held' || row.reason !== 'call_thread') continue;
    const bridgeId = row.key.replace(/^call_thread:/, '');
    if (!isUuid(bridgeId)) continue;
    const [bridge] = await scope.tx
      .select({ id: schema.bridgeCalls.id })
      .from(schema.bridgeCalls)
      .where(
        and(
          eq(schema.bridgeCalls.businessId, scope.businessId),
          eq(schema.bridgeCalls.id, bridgeId),
          eq(schema.bridgeCalls.status, 'ringing_assignee'),
          isNull(schema.bridgeCalls.parentCallSid),
          like(schema.bridgeCalls.runId, 'ben:%'),
        ),
      );
    if (bridge) callWaiting.set(row.key, { bridgeId });
  }
  // A held price card's draft, priced as the customer would pay it booking now.
  const reviews = new Map<string, NonNullable<Extract<ExceptionItem, { kind: 'held' }>['review']>>();
  for (const row of open) {
    if (row.kind !== 'held' || !row.context.review) continue;
    const { quoteVersionId, reasons } = row.context.review;
    const version = await loadQuoteVersion(scope, quoteVersionId);
    if (!version) continue;
    const totalPence = (await instantFastTrackPrice(scope, version)).totalPence;
    const dearestTotalPence = await dearestPickPence(scope, version);
    const landlord = await landlordQuoteOf(scope, version.jobId);
    reviews.set(row.key, {
      versionId: quoteVersionId,
      reasons,
      totalPence,
      ...(dearestTotalPence > totalPence ? { dearestTotalPence } : {}),
      ...(landlord && !landlord.days.length ? { awaitingTenantDays: true } : {}),
      // The open either-or options follow the lines: his pass sends them too, and he may change them.
      lines: [
        ...version.lines,
        ...version.alternatives.map((option) => ({
          ...option,
          description: namedOnCard({ ...option, spare: true }),
        })),
      ]
        .filter((line) => line.status !== 'declined')
        .map((line) => ({
          lineKey: line.lineKey,
          description: line.description,
          minutes: line.minutes,
          pence: line.linePence,
        })),
    });
  }
  // A visit card's why, and the wording of the line the handyman could not price unseen.
  const visits = new Map<string, NonNullable<Extract<ExceptionItem, { kind: 'held' }>['visit']>>();
  for (const row of open) {
    if (row.kind !== 'held' || !row.context.visit) continue;
    const { quoteVersionId, lineKey, why } = row.context.visit;
    const [line] = lineKey
      ? await scope.tx
          .select({ description: schema.quoteLines.description, spare: schema.quoteLines.spare })
          .from(schema.quoteLines)
          .where(
            and(
              eq(schema.quoteLines.businessId, scope.businessId),
              eq(schema.quoteLines.quoteVersionId, quoteVersionId),
              eq(schema.quoteLines.lineKey, lineKey),
            ),
          )
      : [];
    visits.set(row.key, { why, ...(line ? { lineDescription: namedOnCard(line) } : {}) });
  }
  // A quote card shows the quote as it stands now, so Ben decides on what would go.
  const unsentQuotes = new Map<
    string,
    NonNullable<Extract<ExceptionItem, { kind: 'held' }>['unsentQuote']>
  >();
  const standings = await readUnsentQuotes(
    scope,
    open.flatMap((row) =>
      row.kind === 'held' && row.context.unsentQuote ? [row.context.unsentQuote.versionId] : [],
    ),
    now,
  );
  const unsentJobIds = [...standings.values()].map((standing) => standing.version.jobId);
  const leadNames = new Map(
    unsentJobIds.length
      ? (
          await scope.tx
            .select({ jobId: assignments.jobId, name: parties.displayName })
            .from(assignments)
            .innerJoin(
              parties,
              and(
                eq(parties.businessId, assignments.businessId),
                eq(parties.id, assignments.contractorPartyId),
              ),
            )
            .where(
              and(
                eq(assignments.businessId, scope.businessId),
                inArray(assignments.jobId, unsentJobIds),
                eq(assignments.role, 'lead'),
                isNull(assignments.releasedAt),
              ),
            )
        ).map((lead) => [lead.jobId, lead])
      : [],
  );
  for (const row of open) {
    if (row.kind !== 'held' || !row.context.unsentQuote) continue;
    const standing = standings.get(row.context.unsentQuote.versionId);
    if (!standing) continue;
    const lead = leadNames.get(standing.version.jobId);
    const openQuestions = openQuestionsOf(standing.version.openQuestions);
    unsentQuotes.set(row.key, {
      draftedAt: row.context.unsentQuote.draftedAt,
      state: standing.state,
      totalPence: standing.version.totalPence,
      // The open either-or options follow the lines: he sends or approves them with the quote.
      lines: [
        ...standing.version.lines.map((line) => ({ description: line.description, pence: line.linePence })),
        ...standing.version.alternatives
          .filter((option) => option.status !== 'declined')
          .map((option) => ({
            description: namedOnCard({ ...option, spare: true }),
            pence: option.linePence,
          })),
      ],
      ...(openQuestions.length ? { openQuestions: openQuestions.map(({ question }) => question) } : {}),
      ...(lead ? { handymanName: lead.name } : {}),
    });
  }
  const jobIds = open.flatMap((row) => (row.jobId ? [row.jobId] : []));
  const records = await loadJobs(scope, jobIds);
  const completionJobIds = open.flatMap((row) =>
    row.reason === 'completion_validation_failed' && row.jobId ? [row.jobId] : [],
  );
  const completions = completionJobIds.length
    ? await scope.tx
        .select()
        .from(jobCompletions)
        .where(
          and(
            eq(jobCompletions.businessId, scope.businessId),
            inArray(jobCompletions.jobId, completionJobIds),
          ),
        )
    : [];
  const completionByJob = new Map(completions.map((row) => [row.jobId, row]));
  const completionViews = await completionCards(scope, completions);
  const customers = await conversationCustomers(
    scope,
    open.flatMap((row) => (!row.jobId && row.conversationId ? [row.conversationId] : [])),
  );
  const landlords = await visitLandlords(
    scope,
    open.flatMap((row) => row.homeVisitId ?? []),
  );
  const homes = await homeVisitsOnCards(
    scope,
    open.flatMap((row) => (row.kind === 'held' && row.context.homeVisitId ? [row.context.homeVisitId] : [])),
  );
  const refunded = new Map<string, number>();
  for (const row of open)
    if (row.kind === 'complaint' && row.jobId && !refunded.has(row.jobId))
      refunded.set(row.jobId, await refundedOnJob(scope, row.jobId));
  // A guarantee refund gives back what is left when it is tried, so its card shows what is left now.
  const owed = new Map<string, number>();
  for (const row of open)
    if (row.kind === 'refund' && row.context.guarantee && row.jobId && !owed.has(row.jobId))
      owed.set(row.jobId, await paidAndNotRefunded(scope, row.jobId));
  // Held money goes back only by a refund: a card still open for its scope check asks only for that.
  const returned = new Set<string>();
  for (const row of open)
    if (
      row.kind === 'unallocated_payment' &&
      row.context.needsScopeReview &&
      row.jobId &&
      (await accountBalance(scope, 'unallocated_receipts', { jobId: row.jobId })) <= 0
    )
      returned.add(row.jobId);
  // A second payment on a job another payment already paid, matched to that job when the card is read.
  const twice = new Set<string>();
  for (const row of open)
    if (row.kind === 'unallocated_payment' && (await paidTwice(scope, { jobId: row.jobId, ...row.context })))
      twice.add(row.id);
  // A refund out with the provider, its answer not yet known, is asked after again for its own amount,
  // and nothing closes its card: shown as one that may still go back.
  const asking = new Map<string, number>();
  for (const row of open)
    if (row.kind === 'complaint' || row.kind === 'refund') {
      const out = await refundOut(scope, row as OpenException<'complaint' | 'refund'>);
      if (out?.amountPence !== undefined) asking.set(row.id, out.amountPence);
    }
  const trails = await loadOfferTrails(
    scope,
    open.flatMap((row) => (row.kind === 'unassigned' && row.jobId ? [row.jobId] : [])),
  );
  // A failed payout and an anomaly about a paid one are each shown with that payout's own payee and amount.
  const failedPayoutIds = open.flatMap((row) =>
    row.kind === 'payout_failed'
      ? [row.context.payoutId]
      : row.kind === 'anomaly' && row.context.payoutId
        ? [row.context.payoutId]
        : [],
  );
  const failedPayouts = failedPayoutIds.length
    ? await scope.tx
        .select({ id: payouts.id, netPence: payouts.netPence, partyId: payouts.contractorPartyId })
        .from(payouts)
        .where(and(eq(payouts.businessId, scope.businessId), inArray(payouts.id, failedPayoutIds)))
    : [];
  const payoutById = new Map(failedPayouts.map((row) => [row.id, row]));
  const found = new Map<string, FoundWorkForOperator>();
  for (const row of open) {
    if (row.kind !== 'found_work') continue;
    const work = await foundWorkForOperator(scope, row.context.extraWorkId);
    if (work) found.set(row.key, work);
  }
  const handymanIds = open.flatMap((row) =>
    row.kind === 'found_work'
      ? [found.get(row.key)?.foundBy ?? row.context.extraWorkId]
      : row.kind === 'outside_guardrails'
        ? [row.context.handymanPartyId]
        : row.kind === 'payout_failed'
          ? [payoutById.get(row.context.payoutId)?.partyId ?? row.context.payoutId]
          : row.kind === 'anomaly' && row.context.payoutId
            ? [payoutById.get(row.context.payoutId)?.partyId ?? row.context.payoutId]
            : [],
  );
  // Ben places a job from its unassigned card, or from a failed completion check on a job nobody holds.
  const placing =
    open.some((row) => row.kind === 'unassigned') ||
    [...completionViews.values()].some((card) => !card.handyman);
  const handymen = placing ? await loadHandymen(scope) : [];
  const names = new Map<string, string>();
  if (handymanIds.length) {
    const rows = await scope.tx
      .select({ id: parties.id, name: parties.displayName })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, [...new Set(handymanIds)])));
    for (const row of rows) names.set(row.id, row.name);
  }
  // The lines that left the handyman's envelope, as the held quote words them, in the quote's order.
  const markedLines = new Map<string, string[]>();
  for (const row of open) {
    if (row.kind !== 'outside_guardrails' || !row.context.lineKeys?.length) continue;
    const lines = await scope.tx
      .select({ description: quoteLines.description, spare: quoteLines.spare })
      .from(quoteLines)
      .where(
        and(
          eq(quoteLines.businessId, scope.businessId),
          eq(quoteLines.quoteVersionId, row.context.versionId),
          inArray(quoteLines.lineKey, row.context.lineKeys),
        ),
      )
      .orderBy(quoteLines.position);
    if (lines.length) markedLines.set(row.key, lines.map(namedOnCard));
  }
  const payers = await tenantRepairPayers(scope, jobIds);
  const tenantsDays = new Set(
    open.flatMap((row) =>
      row.reason === 'no_bookable_dates' && row.jobId && payers.has(row.jobId) ? [row.key] : [],
    ),
  );
  const treeCards = new Set<string>();
  for (const row of open)
    if (row.kind === 'unassigned' && row.jobId && (await isTreeJob(scope, row.jobId))) treeCards.add(row.key);
  return open
    .flatMap((row) => {
      const completion = row.jobId ? completionByJob.get(row.jobId) : undefined;
      if (!row.jobId) {
        const customer = row.homeVisitId
          ? landlords.get(row.homeVisitId)
          : row.conversationId
            ? customers.get(row.conversationId)
            : undefined;
        if (customer === undefined) return [];
        const item = toItem(
          row,
          null,
          customer.name,
          customer.partyId,
          [],
          names,
          handymen,
          refunded,
          owed,
          returned,
          twice,
          asking,
          payoutById,
        );
        const homeVisit = row.kind === 'held' && homes.get(row.context.homeVisitId ?? '');
        return [homeVisit ? { ...item, homeVisit } : item];
      }
      const record = records.get(row.jobId);
      return record
        ? [
            toItem(
              row,
              record.card,
              record.customerName,
              record.customerPartyId,
              trails.get(row.jobId) ?? [],
              names,
              handymen,
              refunded,
              owed,
              returned,
              twice,
              asking,
              payoutById,
              completion,
            ),
          ]
        : [];
    })
    .map((item) =>
      item.kind === 'held'
        ? {
            ...item,
            ...(recoveries.get(item.id) ? { recovery: recoveries.get(item.id) } : {}),
            ...(callTasks.get(item.id) ? { callTask: callTasks.get(item.id) } : {}),
            ...(nightVideos.get(item.id) ? { nightVisitVideo: nightVideos.get(item.id) } : {}),
            ...(siteNotes.get(item.id) ? { siteNote: siteNotes.get(item.id) } : {}),
            ...(callWords.get(item.id) ? { callWords: callWords.get(item.id) } : {}),
            ...(callThreads.get(item.id) ? { callThread: callThreads.get(item.id) } : {}),
            ...(callGaps.has(item.id) ? { callGap: callGaps.get(item.id) } : {}),
            ...(callWaiting.has(item.id) ? { callWaiting: callWaiting.get(item.id) } : {}),
            ...(visits.get(item.id) ? { visit: visits.get(item.id) } : {}),
            ...(unsentQuotes.get(item.id) ? { unsentQuote: unsentQuotes.get(item.id) } : {}),
            ...(reviews.get(item.id) ? { review: reviews.get(item.id) } : {}),
            ...(leadFlagNotes.has(item.id) ? { leadFlagNotes: leadFlagNotes.get(item.id) } : {}),
            ...completionOnCard(item, completionViews, handymen),
            ...(tenantsDays.has(item.id) ? { tenantsRepair: true } : {}),
          }
        : item.kind === 'found_work'
          ? { ...item, ...foundCard(found.get(item.id), names) }
          : item.kind === 'outside_guardrails' && markedLines.has(item.id)
            ? { ...item, lines: markedLines.get(item.id) }
            : item.kind === 'unassigned' && treeCards.has(item.id)
              ? { ...item, treeWork: true }
              : item,
    )
    .map((item) => {
      const payerName = item.job ? payers.get(item.job.jobId) : undefined;
      return payerName ? { ...item, payerName } : item;
    });
};

/** The landlord's name on each of these jobs that is a repair a tenant reported, by job. */
async function tenantRepairPayers(
  scope: BusinessScope,
  jobIds: readonly string[],
): Promise<Map<string, string>> {
  if (!jobIds.length) return new Map();
  const rows = await scope.tx
    .select({ jobId: jobs.id, name: parties.displayName })
    .from(jobs)
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobs.customerPartyId)))
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        inArray(jobs.id, [...jobIds]),
        isNotNull(jobs.tenantPartyId),
      ),
    );
  return new Map(rows.map((row) => [row.jobId, row.name]));
}

/** The landlord each home visit was for, by visit: who a card about its payout is shown against. */
async function visitLandlords(
  scope: BusinessScope,
  visitIds: readonly string[],
): Promise<Map<string, { name: string; partyId: string }>> {
  if (!visitIds.length) return new Map();
  const rows = await scope.tx
    .select({ visitId: homeVisits.id, partyId: parties.id, name: parties.displayName })
    .from(homeVisits)
    .innerJoin(
      landlords,
      and(eq(landlords.businessId, homeVisits.businessId), eq(landlords.id, homeVisits.landlordId)),
    )
    .innerJoin(parties, and(eq(parties.businessId, landlords.businessId), eq(parties.id, landlords.partyId)))
    .where(and(eq(homeVisits.businessId, scope.businessId), inArray(homeVisits.id, [...visitIds])));
  return new Map(rows.map((row) => [row.visitId, { name: row.name, partyId: row.partyId }]));
}

/** The facts each failed completion check's card shows, by job, read as the cards are. */
async function completionCards(
  scope: BusinessScope,
  completions: readonly (typeof jobCompletions.$inferSelect)[],
): Promise<Map<string, CompletionCard>> {
  const cards = new Map<string, CompletionCard>();
  if (!completions.length) return cards;
  const jobIds = completions.map((row) => row.jobId);
  const leads = await scope.tx
    .select({ jobId: assignments.jobId, partyId: parties.id, name: parties.displayName })
    .from(assignments)
    .innerJoin(
      parties,
      and(eq(parties.businessId, assignments.businessId), eq(parties.id, assignments.contractorPartyId)),
    )
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        inArray(assignments.jobId, jobIds),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  const phones = await phonesOfParties(
    scope,
    leads.map((lead) => lead.partyId),
  );
  const completerIds = completions.flatMap((row) => {
    const id = row.completedBy.replace(/^party:/, '');
    return isUuid(id) ? [id] : [];
  });
  const completers = completerIds.length
    ? await scope.tx
        .select({ id: parties.id, name: parties.displayName })
        .from(parties)
        .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, completerIds)))
    : [];
  const holds = await completionHolds(scope, jobIds);
  const billed = await scope.tx
    .select({ id: invoices.id, jobId: invoices.jobId })
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, scope.businessId),
        inArray(invoices.jobId, jobIds),
        ne(invoices.status, 'void'),
      ),
    );
  for (const row of completions) {
    const invoice = billed.find((one) => one.jobId === row.jobId);
    const balance = invoice ? await invoiceBalance(scope, invoice.id) : null;
    const doneBy = completers.find((party) => row.completedBy === `party:${party.id}`);
    const lead = leads.find((one) => one.jobId === row.jobId);
    const other = holds.find((card) => card.jobId === row.jobId);
    cards.set(row.jobId, {
      invoiceDuePence: balance ? Math.max(0, balance.outstandingPence) : null,
      refundablePence: Math.max(0, (balance?.paidPence ?? 0) - (await refundedOnJob(scope, row.jobId))),
      doneBy: doneBy ? { name: doneBy.name, at: row.completedAt.toISOString() } : null,
      handyman: lead
        ? { partyId: lead.partyId, name: lead.name, mobile: phones.get(lead.partyId) ?? null }
        : null,
      ...(other ? { otherCard: { id: other.key, kind: other.kind, reason: other.reason } } : {}),
    });
  }
  return cards;
}

const completionOnCard = (
  item: Extract<ExceptionItem, { kind: 'held' }>,
  cards: ReadonlyMap<string, CompletionCard>,
  handymen: Handyman[],
) => {
  const card =
    item.reason === 'completion_validation_failed' && item.job ? cards.get(item.job.jobId) : undefined;
  return card ? { completion: card, ...(card.handyman ? {} : { handymen }) } : {};
};

/** What a `found_work` card shows of the find. Its photos are signed when read (`withReceiptPhotos`). */
const foundCard = (work: FoundWorkForOperator | undefined, names: ReadonlyMap<string, string>) => ({
  handymanName: (work && names.get(work.foundBy)) ?? 'A handyman',
  description: work?.description ?? '',
  video: work?.videoId ? { documentId: work.videoId, url: null } : null,
  videoWords: work?.videoWords ?? null,
  questions: work?.questions ?? [],
  photos: (work?.photoIds ?? []).map((documentId) => ({ documentId, url: null })),
  agreed: work?.agreed ?? [],
  removeLineKeys: work?.removeLineKeys ?? [],
  estimate: work?.estimate ?? [],
});

function toItem(
  row: OpenException,
  job: JobCard | null,
  customerName: string,
  customerPartyId: string,
  offers: OfferTrail[],
  names: ReadonlyMap<string, string>,
  handymen: Handyman[],
  refunded: ReadonlyMap<string, number>,
  owed: ReadonlyMap<string, number>,
  returned: ReadonlySet<string>,
  twice: ReadonlySet<string>,
  asking: ReadonlyMap<string, number>,
  payoutById: ReadonlyMap<string, { netPence: number; partyId: string }>,
  completion?: typeof jobCompletions.$inferSelect,
): ExceptionItem {
  const outPence = asking.get(row.id);
  const shared = {
    id: row.key,
    conversationId: row.conversationId,
    job,
    customerName,
    customerPartyId,
    since: row.raisedAt.toISOString(),
    urgency: row.urgency,
    assignee: row.assignee,
  };
  switch (row.kind) {
    case 'unassigned':
      return {
        ...shared,
        kind: 'unassigned',
        reason: isUnassignedReason(row.reason) ? row.reason : 'nobody_to_offer',
        offers,
        handymen,
      };
    case 'outside_guardrails':
      return {
        ...shared,
        kind: 'outside_guardrails',
        reason: isBreachKind(row.reason) ? row.reason : 'time_outside_steps',
        handymanName: names.get(row.context.handymanPartyId) ?? 'A handyman',
        estimatedMinutes: row.context.estimatedMinutes,
        proposedMinutes: row.context.proposedMinutes,
        stepMinutes: row.context.stepMinutes,
        maxSteps: row.context.maxSteps,
      };
    case 'found_work':
      return {
        ...shared,
        kind: 'found_work',
        reason: row.reason as FoundWorkBenReason,
        ...foundCard(undefined, names),
      };
    case 'complaint':
      return {
        ...shared,
        kind: 'complaint',
        reason: row.reason,
        refundedPence: row.jobId ? (refunded.get(row.jobId) ?? 0) : 0,
        ...(row.context.refundFailed ? { refundFailed: row.context.refundFailed } : {}),
        ...(outPence !== undefined ? { pendingPence: outPence } : {}),
      };
    case 'refund':
      return {
        ...shared,
        kind: 'refund',
        // One out with the provider is asked after again for its own amount.
        amountPence:
          row.context.guarantee && outPence === undefined && row.jobId
            ? (owed.get(row.jobId) ?? row.context.amountPence)
            : row.context.amountPence,
        reason: row.reason,
        ...(row.context.refundFailed ? { refundFailed: row.context.refundFailed } : {}),
        ...(outPence !== undefined ? { pendingPence: outPence } : {}),
        ...(row.context.guarantee ? { guarantee: true as const } : {}),
      };
    case 'unallocated_payment':
      return {
        ...shared,
        kind: 'unallocated_payment',
        amountPence: row.context.amountPence,
        ...(row.context.needsScopeReview ? { needsScopeReview: true as const } : {}),
        ...(row.jobId && returned.has(row.jobId) ? { returned: true as const } : {}),
        ...(twice.has(row.id) ? { paidTwice: true as const } : {}),
      };
    case 'paid_without_date':
      return { ...shared, kind: 'paid_without_date' };
    case 'receipt_to_check':
      return { ...shared, kind: 'receipt_to_check', material: row.context.material ?? null };
    case 'message_unsent':
      return {
        ...shared,
        kind: 'message_unsent',
        reason: row.context.refusal,
        ...(row.context.handymanPartyId ? { handymanPartyId: row.context.handymanPartyId } : {}),
      };
    case 'call_to_reconcile':
      return { ...shared, kind: 'call_to_reconcile' };
    case 'below_paid':
      return {
        ...shared,
        kind: 'below_paid',
        proposedTotalPence: row.context.proposedTotalPence,
        paidPence: row.context.paidPence,
      };
    case 'payout_failed': {
      const payout = payoutById.get(row.context.payoutId);
      return {
        ...shared,
        kind: 'payout_failed',
        payoutId: row.context.payoutId,
        ...(row.homeVisitId ? { homeVisitId: row.homeVisitId } : {}),
        handymanName: (payout && names.get(payout.partyId)) ?? 'the handyman',
        failure: row.context.failure,
        attempts: row.context.attempts,
        owedPence: payout?.netPence ?? 0,
        ...(row.context.sentPence !== undefined ? { sentPence: row.context.sentPence } : {}),
        ...(row.context.postedPence !== undefined ? { postedPence: row.context.postedPence } : {}),
      };
    }
    case 'escalation':
      return {
        ...shared,
        kind: 'escalation',
        reason: row.context.escalations[0]!,
        escalations: row.context.escalations,
        conversationId: row.conversationId,
        ...(row.context.turnId ? { turnId: row.context.turnId } : {}),
      };
    case 'payment_failed':
      return {
        ...shared,
        kind: 'payment_failed',
        stage: row.context.stage,
        amountPence: row.context.amountPence,
      };
    case 'anomaly': {
      const payout = row.context.payoutId ? payoutById.get(row.context.payoutId) : undefined;
      return {
        ...shared,
        kind: 'anomaly',
        check: row.context.check,
        expectedPence: row.context.expectedPence,
        actualPence: row.context.actualPence,
        ...(row.context.payoutId ? { payoutId: row.context.payoutId } : {}),
        ...(payout ? { payoutNetPence: payout.netPence } : {}),
        ...(payout && names.get(payout.partyId) ? { payoutHandymanName: names.get(payout.partyId)! } : {}),
      };
    }
    case 'held':
      return {
        ...shared,
        kind: 'held',
        reason: row.reason,
        ...(row.context.handymanPartyId ? { handymanPartyId: row.context.handymanPartyId } : {}),
        ...(row.context.economics ? { economics: row.context.economics } : {}),
        ...(row.context.commercialPullback ? { commercialPullback: row.context.commercialPullback } : {}),
        ...(row.context.deskModel ? { deskModel: row.context.deskModel } : {}),
        ...(row.context.reviewDueAt ? { reviewDueAt: row.context.reviewDueAt } : {}),
        ...(row.context.callback ? { callback: row.context.callback } : {}),
        ...(row.context.quoteWait
          ? {
              quoteWait: {
                waitingSince: row.context.quoteWait.waitingSince,
                ...(row.context.quoteWait.why ? { why: row.context.quoteWait.why } : {}),
              },
            }
          : {}),
        ...(row.reason === 'completion_validation_failed'
          ? {
              completionFailures: completion?.validationFailures ?? [],
              completionReason: completion?.reason ?? null,
            }
          : {}),
      };
  }
}

/** The home visits cards are about, each by the home it is at: a visit is no job to name them by. */
async function homeVisitsOnCards(scope: BusinessScope, visitIds: readonly string[]) {
  if (!visitIds.length) return new Map<string, NonNullable<HeldException['homeVisit']>>();
  const { homeVisits, properties } = schema;
  const rows = await scope.tx
    .select({
      visitId: homeVisits.id,
      landlordId: homeVisits.landlordId,
      day: homeVisits.day,
      address: properties.address,
      postcode: properties.postcode,
    })
    .from(homeVisits)
    .innerJoin(
      properties,
      and(eq(properties.businessId, homeVisits.businessId), eq(properties.id, homeVisits.propertyId)),
    )
    .where(and(eq(homeVisits.businessId, scope.businessId), inArray(homeVisits.id, [...visitIds])));
  return new Map(
    rows.map(({ address, postcode, ...visit }) => [
      visit.visitId,
      { ...visit, address: addressLine(address, postcode) },
    ]),
  );
}

/** How many open jobs are not on the queue. */
async function runningFine(scope: BusinessScope, onTheQueue: ReadonlySet<string>): Promise<number> {
  const open = await scope.tx
    .select({ jobId: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.stage, OPEN_STAGES)));
  return open.filter((row) => !onTheQueue.has(row.jobId)).length;
}

/**
 * A customer's message that names no job, from a customer with more than one live job: one item per
 * live job, sharing the message (`which_job`). Ben puts it on one (`deskRouteHeldTurn`), which clears both.
 */
export const messagesForWhichJob: ExceptionSource = async (scope, now) => {
  const holds = await waitingOnTheCustomer(scope, await whichJobHolds(scope), now);
  const records = await loadJobs(
    scope,
    holds.map((hold) => hold.jobId),
  );
  return holds.flatMap(({ jobId, turnId, since }): ExceptionItem[] => {
    const record = records.get(jobId);
    return record
      ? [
          {
            id: `held:which_job:${turnId}:${jobId}`,
            kind: 'held',
            job: record.card,
            customerName: record.customerName,
            customerPartyId: record.customerPartyId,
            since,
            reason: 'which_job',
            urgency: EXCEPTION_URGENCY.held,
            assignee: 'desk',
            turnId,
          },
        ]
      : [];
  });
};

/** How long a message the desk has asked "which job?" about waits for the customer's answer before it is Ben's. */
export const WHICH_JOB_ANSWER_WAIT_MS = 24 * 60 * 60 * 1000;

/**
 * The holds still Ben's: one the desk has asked the customer about (the which-job question went
 * after it) waits for their answer, which files it, for a day before it reaches his desk (ruling
 * 277). A message acknowledged for an escalation was never asked about and is his at once. So is one
 * that needs a scope review: it closes quotes and only a person can end it, so no answer of the
 * customer's, nor Ben's own placing of it, may leave it off his desk.
 */
async function waitingOnTheCustomer<H extends { turnId: string; since: string }>(
  scope: BusinessScope,
  holds: H[],
  now: Date,
): Promise<H[]> {
  const kept: H[] = [];
  for (const hold of holds) {
    if (
      now.getTime() - Date.parse(hold.since) >= WHICH_JOB_ANSWER_WAIT_MS ||
      (await readHeldTurn(scope, hold.turnId))?.materialReviewRequired
    ) {
      kept.push(hold);
      continue;
    }
    const [held] = await scope.tx
      .select({ conversationId: schema.turns.conversationId, at: schema.turns.occurredAt })
      .from(schema.turns)
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, hold.turnId)));
    const asked = held
      ? (
          await scope.tx
            .select({ body: schema.turns.body, at: schema.turns.occurredAt })
            .from(schema.turns)
            .where(
              and(
                eq(schema.turns.businessId, scope.businessId),
                eq(schema.turns.conversationId, held.conversationId),
                eq(schema.turns.direction, 'outbound'),
                eq(schema.turns.approver, 'system:case_router'),
              ),
            )
        ).some((turn) => turn.at >= held.at && turn.body.startsWith(WHICH_JOB_QUESTION_START))
      : false;
    if (!asked) kept.push(hold);
  }
  return kept;
}

/** The message a `which_job` item holds, with the jobs it was held between. Null when none is held. */
export async function heldTurn(scope: BusinessScope, turnId: string): Promise<HeldTurnView | null> {
  const held = await readHeldTurn(scope, turnId);
  if (!held) return null;
  const records = await loadJobs(scope, held.jobIds);
  const listed = held.jobIds.flatMap((jobId) => {
    const record = records.get(jobId);
    return record ? [record] : [];
  });
  return {
    turnId: held.turnId,
    materialReviewRequired: held.materialReviewRequired,
    customerName: listed[0]?.customerName ?? '',
    messages: held.messages.map((message) => ({ ...message, at: message.at.toISOString() })),
    jobs: listed.map((record) => record.card),
    routableJobIds: held.liveJobIds,
    ...(held.attributedJobId ? { attributedJobId: held.attributedJobId } : {}),
  };
}

/** The stages a booked job waits in for the handyman to set off. */
const AWAITING_START = ['scheduled', 'in_progress'] as const;

/**
 * A booked visit whose start has passed while the handyman has not set off (`late_start`): a watch,
 * not a decision (`WATCH_HOLD_REASONS`). It is read from the booking and the job as they stand, so
 * it clears itself when he taps that he is on his way or the booking moves. One item per booking.
 */
export const lateStarts: ExceptionSource = async (scope, now) => {
  const late = await scope.tx
    .select({ bookingId: bookings.id, jobId: bookings.jobId, startsAt: bookings.startsAt })
    .from(bookings)
    .innerJoin(jobs, and(eq(jobs.businessId, bookings.businessId), eq(jobs.id, bookings.jobId)))
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.status, 'confirmed'),
        isNull(bookings.changeOfBookingId),
        isNotNull(bookings.startsAt),
        lt(bookings.startsAt, now),
        inArray(jobs.stage, [...AWAITING_START]),
        isNull(jobs.progressStep),
        isNull(jobs.closedAt),
      ),
    );
  if (!late.length) return [];
  const records = await loadJobs(
    scope,
    late.map((row) => row.jobId),
  );
  return late.flatMap(({ bookingId, jobId, startsAt }): ExceptionItem[] => {
    const record = records.get(jobId);
    return record && startsAt
      ? [
          {
            id: `held:late_start:${bookingId}`,
            kind: 'held',
            job: record.card,
            customerName: record.customerName,
            customerPartyId: record.customerPartyId,
            since: startsAt.toISOString(),
            reason: 'late_start',
            urgency: EXCEPTION_URGENCY.held,
            assignee: 'desk',
          },
        ]
      : [];
  });
};

/**
 * The table, the messages held for `which_job`, which are read from the turns they hold, and the
 * late starts, read from the bookings. Extra sources are added by `createApp`; they are not a
 * second queue.
 */
export const CORE_EXCEPTION_SOURCES: readonly ExceptionSource[] = [
  storedExceptions,
  messagesForWhichJob,
  lateStarts,
];

/** Each card with when its customer last wrote or rang in, read once for the whole queue. */
async function withLastHeard(scope: BusinessScope, items: ExceptionItem[]): Promise<ExceptionItem[]> {
  const asked = [...new Set(items.flatMap((item) => item.customerPartyId ?? []))];
  if (!asked.length) return items;
  const { conversations, turns } = schema;
  const rows = await scope.tx
    .select({ partyId: conversations.partyId, at: max(turns.occurredAt) })
    .from(turns)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.direction, 'inbound'),
        inArray(conversations.partyId, asked),
      ),
    )
    .groupBy(conversations.partyId);
  const heard = new Map(rows.map((row) => [row.partyId, row.at]));
  return items.map((item) => {
    const at = item.customerPartyId ? heard.get(item.customerPartyId) : undefined;
    return at ? { ...item, customerHeardAt: at.toISOString() } : item;
  });
}

/**
 * The exceptions queue, ranked by how much is at stake, then by how long it has waited. Two items
 * equal on both keep a stable order, by id. `extras` are read after the table and ranked with it.
 */
export async function exceptionsQueue(
  scope: BusinessScope,
  now: Date,
  extras: readonly ExceptionSource[] = [],
): Promise<ExceptionsView> {
  const items: ExceptionItem[] = [...(await storedExceptions(scope, now))];
  for (const source of [messagesForWhichJob, lateStarts, ...extras])
    items.push(...(await source(scope, now)));
  items.sort((a, b) => b.urgency - a.urgency || a.since.localeCompare(b.since) || a.id.localeCompare(b.id));
  return {
    items: await withLastHeard(scope, items),
    refundLimitPence: await readRefundLimit(scope),
    leads: await speedToLead(scope, now),
    runningFine: await runningFine(
      scope,
      new Set(items.flatMap((item) => (item.job ? [item.job.jobId] : []))),
    ),
  };
}

const RECEIPT_PREFIX = 'receipt_to_check:';

/**
 * A signed read URL for each receipt card, minted now. The URL expires, so it is not stored on the
 * exception. Null when the store does not hold the object.
 */
export async function withReceiptPhotos(
  scope: BusinessScope,
  view: ExceptionsView,
  store: ObjectStore,
  requestUrl: string,
): Promise<ExceptionsView> {
  const ids = view.items.flatMap((item) => {
    if (item.kind === 'held' && item.callTask) return item.callTask.media.map((media) => media.documentId);
    if (item.kind === 'held' && item.nightVisitVideo) return [item.nightVisitVideo.documentId];
    if (item.kind === 'found_work')
      return [...item.photos, ...(item.video ? [item.video] : [])].map((file) => file.documentId);
    if (item.kind !== 'receipt_to_check' || !item.id.startsWith(RECEIPT_PREFIX)) return [];
    const id = item.id.slice(RECEIPT_PREFIX.length);
    return isUuid(id) ? [id] : [];
  });
  const keys = new Map<string, { storageKey: string; durability: string; kind: string }>();
  if (ids.length) {
    const rows = await scope.tx
      .select({
        id: documents.id,
        storageKey: documents.storageKey,
        durability: documents.durability,
        kind: documents.kind,
      })
      .from(documents)
      .where(and(eq(documents.businessId, scope.businessId), inArray(documents.id, ids)));
    for (const row of rows) keys.set(row.id, row);
  }
  const items = await Promise.all(
    view.items.map(async (item) => {
      if (item.kind === 'held' && item.nightVisitVideo) {
        const document = keys.get(item.nightVisitVideo.documentId);
        const signed = document ? await signDocumentRead(store, document) : null;
        return {
          ...item,
          nightVisitVideo: {
            documentId: item.nightVisitVideo.documentId,
            url: signed ? absoluteObjectUrl(requestUrl, signed) : null,
          },
        };
      }
      if (item.kind === 'held' && item.callTask)
        return {
          ...item,
          callTask: {
            ...item.callTask,
            media: await Promise.all(
              item.callTask.media.map(async (media) => {
                const document = keys.get(media.documentId);
                const signed = document ? await signDocumentRead(store, document) : null;
                return { ...media, url: signed ? absoluteObjectUrl(requestUrl, signed) : null };
              }),
            ),
          },
        };
      if (item.kind === 'found_work') {
        const signedFile = async ({ documentId }: { documentId: string }) => {
          const document = keys.get(documentId);
          const signed = document ? await signDocumentRead(store, document) : null;
          return { documentId, url: signed ? absoluteObjectUrl(requestUrl, signed) : null };
        };
        return {
          ...item,
          photos: await Promise.all(item.photos.map(signedFile)),
          video: item.video ? await signedFile(item.video) : null,
        };
      }
      if (item.kind !== 'receipt_to_check') return item;
      const id = item.id.startsWith(RECEIPT_PREFIX) ? item.id.slice(RECEIPT_PREFIX.length) : '';
      const document = isUuid(id) ? keys.get(id) : undefined;
      const signed = document ? await signDocumentRead(store, document) : null;
      return {
        ...item,
        photoUrl: signed ? absoluteObjectUrl(requestUrl, signed) : null,
        ...(document?.kind === 'price_photo' ? { pricePhoto: true as const } : {}),
      };
    }),
  );
  return { ...view, items };
}

/** How many jobs the desk's list carries at most. It is a list to look through, not a report. */
const DESK_JOBS_LIMIT = 200;

/**
 * Active and finished jobs in the business, newest first, with who holds them. The customer's own
 * number is on each card only for a viewer who may see it.
 */
export async function deskJobs(scope: BusinessScope, principal: Principal): Promise<DeskJobsView> {
  const open = await scope.tx
    .select({ jobId: jobs.id })
    .from(jobs)
    .where(
      and(eq(jobs.businessId, scope.businessId), inArray(jobs.stage, [...OPEN_STAGES, 'done', 'closed'])),
    )
    .orderBy(desc(jobs.createdAt), desc(jobs.id))
    .limit(DESK_JOBS_LIMIT);
  const jobIds = open.map((row) => row.jobId);
  if (!jobIds.length) return { jobs: [] };
  const records = await loadJobs(scope, jobIds);

  const leads = await scope.tx
    .select({ jobId: assignments.jobId, name: parties.displayName })
    .from(assignments)
    .innerJoin(
      parties,
      and(eq(parties.businessId, assignments.businessId), eq(parties.id, assignments.contractorPartyId)),
    )
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        inArray(assignments.jobId, jobIds),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  const leadOf = new Map(leads.map((row) => [row.jobId, row.name]));
  const phones = can(principal, 'customers.see_contact')
    ? await phonesOfParties(
        scope,
        [...records.values()].map((record) => record.customerPartyId),
      )
    : new Map<string, string>();
  const customerIds = [...new Set([...records.values()].map((record) => record.customerPartyId))];
  const contacts = await scope.tx
    .select({ partyId: schema.conversations.partyId, at: max(schema.turns.occurredAt) })
    .from(schema.turns)
    .innerJoin(
      schema.conversations,
      and(
        eq(schema.conversations.businessId, schema.turns.businessId),
        eq(schema.conversations.id, schema.turns.conversationId),
      ),
    )
    .where(
      and(eq(schema.turns.businessId, scope.businessId), inArray(schema.conversations.partyId, customerIds)),
    )
    .groupBy(schema.conversations.partyId);
  const contactOf = new Map(contacts.map((row) => [row.partyId, row.at]));
  const openJobs = [...records.values()].filter((record) => record.open);
  const eyes = await keepAnEyeOf(
    scope,
    openJobs.map((record) => ({ jobId: record.card.jobId, customerPartyId: record.customerPartyId })),
    await loadCurrentQuoteVersions(
      scope,
      openJobs.map((record) => record.card.jobId),
    ),
  );

  return {
    jobs: jobIds.flatMap((jobId) => {
      const record = records.get(jobId);
      const customerPhone = record && phones.get(record.customerPartyId);
      const keepAnEye = eyes.get(jobId);
      const lastContactAt = record && contactOf.get(record.customerPartyId);
      return record
        ? [
            {
              ...record.card,
              customerName: record.customerName,
              customerPartyId: record.customerPartyId,
              leadName: leadOf.get(jobId) ?? null,
              ...(customerPhone ? { customerPhone } : {}),
              ...(keepAnEye ? { keepAnEye } : {}),
              ...(lastContactAt ? { lastContactAt: lastContactAt.toISOString() } : {}),
            },
          ]
        : [];
    }),
  };
}

export async function deskErasurePerson(scope: BusinessScope, identifier: string) {
  const address = parseAddress(identifier);
  const match = address ? await findPartyByAddress(scope, address) : null;
  if (!match) return { person: null };
  const [person] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, match.partyId)));
  if (!person) return { person: null };
  const [total] = await scope.tx
    .select({ value: count() })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), jobInvolves(match.partyId)));
  const contacts = await addressesOfParty(scope, match.partyId);
  return {
    person: {
      partyId: match.partyId,
      name: person.name,
      jobCount: total?.value ?? 0,
      contactCount: contacts.length,
    },
  };
}
