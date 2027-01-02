/**
 * Removing a row's personal content in place: the one way erasure and retention change a row.
 *
 * Nothing is deleted. The application role cannot delete a row (AGENTS.md), and the rows that point
 * at one would break if it went, so the row stays with its personal content removed and a mark
 * saying when. Each change is written with its own event through `appendEvent`, whose payload says
 * why (`erasure` or `retention`) and names the request, never what was removed. The event record is
 * untouched: it held no personal data to begin with.
 *
 * Each function changes a row only if it is not already marked, and answers whether it did, so a
 * retried erasure or a second sweep writes nothing twice.
 */
import type { Actor, EventType, RedactionReason } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { HOME_VISIT_ROOMS, HOME_VISIT_WALK } from '@handy-os/domain';
import { redactQuoteVersionWords } from '@handy-os/quoting';
import { and, eq, isNotNull, isNull, notLike } from 'drizzle-orm';

const {
  parties,
  partyIdentifiers,
  properties,
  turns,
  caseFiles,
  documents,
  bridgeCalls,
  exceptions,
  decisionRationales,
  jobCompletions,
  objectives,
  feedPosts,
  emailLog,
  inboundReceipts,
  tenancies,
  homeItems,
  homePlaces,
  landlordNotes,
  notes,
  homeIssues,
  homeVisitChecks,
  spamTags,
  siteQuotes,
} = schema;

/** The name an erased person is shown under. */
export const ERASED_NAME = 'Erased person';
/** What stands in for words removed from inside the desk's record. */
export const ERASED_WORDS = '[erased]';

export interface Redaction {
  reason: RedactionReason;
  /** The erasure request behind it, when there is one. */
  requestId?: string;
  actor: Actor;
  now: Date;
}

async function record(
  scope: BusinessScope,
  type: Extract<
    EventType,
    | 'party.erased'
    | 'party.identifier_erased'
    | 'job.redacted'
    | 'objective.redacted'
    | 'site_quote.redacted'
    | 'job.completion_redacted'
    | 'property.redacted'
    | 'turn.redacted'
    | 'casefile.redacted'
    | 'document.erased'
    | 'bridge.redacted'
    | 'exception.redacted'
    | 'spam_tag.redacted'
    | 'agent.rationale_redacted'
    | 'feed_post.redacted'
    | 'inbound_receipt.redacted'
    | 'email_log.redacted'
    | 'tenancy.redacted'
    | 'landlord_note.redacted'
    | 'note.redacted'
    | 'home_place.redacted'
    | 'home_item.redacted'
    | 'home_visit_check.redacted'
    | 'home_issue.redacted'
  >,
  subjectId: string,
  how: Redaction,
  /**
   * A row with no mark of its own (a job, its title, its completion) is told apart by its content,
   * so a later request can find words an earlier one was not yet written to remove: its event is
   * keyed by the request as well, where a marked row's is keyed by the row alone.
   */
  perRequest = false,
): Promise<void> {
  await appendEvent(scope, {
    type,
    actor: how.actor,
    subjectId,
    payload: { reason: how.reason, ...(how.requestId ? { requestId: how.requestId } : {}) },
    idempotencyKey: perRequest
      ? `${type}:${subjectId}:${how.requestId ?? how.reason}`
      : `${type}:${subjectId}`,
    occurredAt: how.now,
  });
}

/** The person's name goes; the row stays as the party everything else points at. */
export async function erasePartyName(
  scope: BusinessScope,
  partyId: string,
  how: Redaction,
): Promise<boolean> {
  const [row] = await scope.tx
    .update(parties)
    .set({ displayName: ERASED_NAME, erasedAt: how.now })
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId), isNull(parties.erasedAt)))
    .returning({ id: parties.id });
  if (!row) return false;
  await record(scope, 'party.erased', row.id, how);
  return true;
}

/** A number or address goes: the row holds `erased:<its id>`, so nothing reaches or matches it again. */
export async function eraseIdentifier(
  scope: BusinessScope,
  identifierId: string,
  how: Redaction,
): Promise<boolean> {
  const [row] = await scope.tx
    .update(partyIdentifiers)
    .set({ value: `erased:${identifierId}`, isPrimary: false, erasedAt: how.now })
    .where(
      and(
        eq(partyIdentifiers.businessId, scope.businessId),
        eq(partyIdentifiers.id, identifierId),
        isNull(partyIdentifiers.erasedAt),
      ),
    )
    .returning({ id: partyIdentifiers.id });
  if (!row) return false;
  await record(scope, 'party.identifier_erased', row.id, how);
  return true;
}

/**
 * The address on a spam tag goes, and the tag stops: there is no longer anyone to stop answering or
 * to put on Ben's card.
 */
export async function redactSpamTag(scope: BusinessScope, tagId: string, how: Redaction): Promise<boolean> {
  const [row] = await scope.tx
    .update(spamTags)
    .set({ address: `erased:${tagId}`, status: 'untagged' })
    .where(
      and(
        eq(spamTags.businessId, scope.businessId),
        eq(spamTags.id, tagId),
        notLike(spamTags.address, 'erased:%'),
      ),
    )
    .returning({ id: spamTags.id });
  if (!row) return false;
  await record(scope, 'spam_tag.redacted', row.id, how);
  return true;
}

/** A property's address, postcode, place, notes and position go. Its jobs keep pointing at it. */
export async function redactProperty(
  scope: BusinessScope,
  propertyId: string,
  how: Redaction,
): Promise<boolean> {
  const [row] = await scope.tx
    .update(properties)
    .set({
      address: {},
      postcode: null,
      placeId: null,
      dedupeKey: `erased:${propertyId}`,
      latitude: null,
      longitude: null,
      accessNotes: null,
      parkingNotes: null,
      redactedAt: how.now,
    })
    .where(
      and(
        eq(properties.businessId, scope.businessId),
        eq(properties.id, propertyId),
        isNull(properties.redactedAt),
      ),
    )
    .returning({ id: properties.id });
  if (!row) return false;
  await record(scope, 'property.redacted', row.id, how);
  return true;
}

/** The name a tenant was added under goes. Which home, and when, stay with the home's record. */
export async function redactTenancy(
  scope: BusinessScope,
  tenancyId: string,
  how: Redaction,
): Promise<boolean> {
  const [row] = await scope.tx
    .update(tenancies)
    .set({ givenName: ERASED_NAME, redactedAt: how.now })
    .where(
      and(
        eq(tenancies.businessId, scope.businessId),
        eq(tenancies.id, tenancyId),
        isNull(tenancies.redactedAt),
      ),
    )
    .returning({ id: tenancies.id });
  if (!row) return false;
  await record(scope, 'tenancy.redacted', row.id, how);
  return true;
}

/** Ben's words about an erased landlord go. That he spoke to them, and when, stay. */
export async function redactLandlordNote(
  scope: BusinessScope,
  noteId: string,
  how: Redaction,
): Promise<boolean> {
  const [row] = await scope.tx
    .update(landlordNotes)
    .set({ body: ERASED_WORDS, redactedAt: how.now })
    .where(
      and(
        eq(landlordNotes.businessId, scope.businessId),
        eq(landlordNotes.id, noteId),
        isNull(landlordNotes.redactedAt),
      ),
    )
    .returning({ id: landlordNotes.id });
  if (!row) return false;
  await record(scope, 'landlord_note.redacted', row.id, how);
  return true;
}

/** The office's words about an erased customer, or about their home, go. */
export async function redactNote(scope: BusinessScope, noteId: string, how: Redaction): Promise<boolean> {
  const [row] = await scope.tx
    .update(notes)
    .set({ body: ERASED_WORDS, redactedAt: how.now })
    .where(and(eq(notes.businessId, scope.businessId), eq(notes.id, noteId), isNull(notes.redactedAt)))
    .returning({ id: notes.id });
  if (!row) return false;
  await record(scope, 'note.redacted', row.id, how);
  return true;
}

/** Where a thing is in an erased person's home goes: the words, not that it was once on file. */
export async function redactHomePlace(
  scope: BusinessScope,
  placeId: string,
  how: Redaction,
): Promise<boolean> {
  const [row] = await scope.tx
    .update(homePlaces)
    .set({ location: ERASED_WORDS, note: '', redactedAt: how.now })
    .where(
      and(
        eq(homePlaces.businessId, scope.businessId),
        eq(homePlaces.id, placeId),
        isNull(homePlaces.redactedAt),
      ),
    )
    .returning({ id: homePlaces.id });
  if (!row) return false;
  await record(scope, 'home_place.redacted', row.id, how);
  return true;
}

/** What was typed about an item in an erased person's home goes. Its photo is a `home_item_photo` document of theirs, erased with their other files. */
export async function redactHomeItem(scope: BusinessScope, itemId: string, how: Redaction): Promise<boolean> {
  const [row] = await scope.tx
    .update(homeItems)
    .set({ item: ERASED_WORDS, make: '', model: '', year: null, redactedAt: how.now })
    .where(
      and(eq(homeItems.businessId, scope.businessId), eq(homeItems.id, itemId), isNull(homeItems.redactedAt)),
    )
    .returning({ id: homeItems.id });
  if (!row) return false;
  await record(scope, 'home_item.redacted', row.id, how);
  return true;
}

/**
 * What was written about a home on a visit goes: the note, and the name of a room the handyman added.
 * What was checked, and how it was found, stay with the home's record.
 */
export async function redactHomeVisitCheck(
  scope: BusinessScope,
  checkId: string,
  how: Redaction,
): Promise<boolean> {
  const [held] = await scope.tx
    .select({ note: homeVisitChecks.note, name: homeVisitChecks.name, kind: homeVisitChecks.kind })
    .from(homeVisitChecks)
    .where(
      and(
        eq(homeVisitChecks.businessId, scope.businessId),
        eq(homeVisitChecks.id, checkId),
        isNull(homeVisitChecks.redactedAt),
      ),
    )
    .for('update');
  if (!held) return false;
  const added =
    held.kind === 'room' &&
    held.name !== HOME_VISIT_WALK &&
    !HOME_VISIT_ROOMS.some((room) => room === held.name);
  await scope.tx
    .update(homeVisitChecks)
    .set({
      note: held.note ? ERASED_WORDS : '',
      // What was said on a room's clip is the occupant's words as much as the note is.
      draft: null,
      ...(added ? { name: ERASED_WORDS } : {}),
      redactedAt: how.now,
    })
    .where(and(eq(homeVisitChecks.businessId, scope.businessId), eq(homeVisitChecks.id, checkId)));
  await record(scope, 'home_visit_check.redacted', checkId, how);
  return true;
}

/** A tenant's words on a home's issue or wish go; that it was reported, and when, stay with the home. */
export async function redactHomeIssue(
  scope: BusinessScope,
  issueId: string,
  how: Redaction,
): Promise<boolean> {
  const [row] = await scope.tx
    .update(homeIssues)
    .set({ title: ERASED_WORDS, redactedAt: how.now })
    .where(
      and(
        eq(homeIssues.businessId, scope.businessId),
        eq(homeIssues.id, issueId),
        isNull(homeIssues.redactedAt),
      ),
    )
    .returning({ id: homeIssues.id });
  if (!row) return false;
  await record(scope, 'home_issue.redacted', row.id, how);
  return true;
}

/** A word that is still someone's: not empty and not already replaced. */
const isWords = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && value !== ERASED_WORDS;

/**
 * The words of a job's scope: its summary, and each work line's title, detail, assumptions and
 * exclusions, all taken down from what the customer said. The lines keep their ids and categories,
 * so the quote's lines still match them, and every other key of the scope is left as it is.
 */
function redactScopeWords(jobScope: Record<string, unknown>): {
  scope: Record<string, unknown>;
  changed: boolean;
} {
  let changed = false;
  const erase = (value: unknown): unknown => {
    if (isWords(value)) {
      changed = true;
      return ERASED_WORDS;
    }
    return Array.isArray(value) ? value.map(erase) : value;
  };
  const next = { ...jobScope };
  if ('summary' in next) next.summary = erase(next.summary);
  if (Array.isArray(next.lines))
    next.lines = next.lines.map((line: unknown) =>
      line && typeof line === 'object'
        ? Object.fromEntries(
            Object.entries(line).map(([key, value]) => [
              key,
              key === 'lineId' || key === 'category' ? value : erase(value),
            ]),
          )
        : erase(line),
    );
  return { scope: next, changed };
}

/**
 * A job loses the customer's words and keeps the record of the work: the timing label and its
 * archived copy go, and so do the words of the scope (`redactScopeWords`). Its id, stage, dates,
 * scope version and the quote priced from it stay.
 */
export async function redactJob(scope: BusinessScope, jobId: string, how: Redaction): Promise<boolean> {
  const mine = and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId));
  const [job] = await scope.tx
    .select({
      timeframe: schema.jobs.customerTimeframe,
      scope: schema.jobs.scope,
      tenantDays: schema.jobs.tenantDays,
    })
    .from(schema.jobs)
    .where(mine)
    .for('update');
  if (!job) return false;
  const words = redactScopeWords(job.scope as Record<string, unknown>);
  if (
    !job.tenantDays &&
    (!job.timeframe || job.timeframe.label === ERASED_WORDS) &&
    !Object.hasOwn(words.scope, 'originalCustomerTimeframe') &&
    !words.changed
  )
    return false;
  const remaining = { ...words.scope };
  delete remaining.originalCustomerTimeframe;
  await scope.tx
    .update(schema.jobs)
    .set({
      scope: remaining,
      tenantDays: null,
      customerTimeframe: job.timeframe ? { ...job.timeframe, label: ERASED_WORDS } : null,
    })
    .where(mine);
  await record(scope, 'job.redacted', jobId, how, true);
  return true;
}

/**
 * The days a tenant said they are in go from a landlord's own job they were only noted on for the
 * visit; its scope and timing are the landlord's words and stay.
 */
export async function redactTenantDays(
  scope: BusinessScope,
  jobId: string,
  how: Redaction,
): Promise<boolean> {
  const mine = and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId));
  const [job] = await scope.tx
    .select({ tenantDays: schema.jobs.tenantDays })
    .from(schema.jobs)
    .where(mine)
    .for('update');
  if (!job?.tenantDays) return false;
  await scope.tx.update(schema.jobs).set({ tenantDays: null }).where(mine);
  await record(scope, 'job.redacted', jobId, how, true);
  return true;
}

/** The title an enquiry is given before anyone has said what the job is: nobody's words. */
const UNTITLED = 'New enquiry';

/** The job's title, written from the customer's description of the work, goes. */
export async function redactObjectiveTitle(
  scope: BusinessScope,
  objectiveId: string,
  how: Redaction,
): Promise<boolean> {
  const mine = and(eq(objectives.businessId, scope.businessId), eq(objectives.id, objectiveId));
  const [row] = await scope.tx.select({ title: objectives.title }).from(objectives).where(mine).for('update');
  if (!row || !isWords(row.title) || row.title === UNTITLED) return false;
  await scope.tx.update(objectives).set({ title: ERASED_WORDS }).where(mine);
  await record(scope, 'objective.redacted', objectiveId, how, true);
  return true;
}

/**
 * A quote made on site loses the raw capture text: what the handyman typed and what Handy read off
 * his recording, which describe the customer's home and what they want done. Its recording and
 * photos are extra-work files and follow the kept-files rule; its quote's prose goes with the quote.
 * One still being filmed or priced goes to Ben with nothing more read, so the worker neither reads the
 * recording nor writes words back after the erasure.
 */
export async function redactSiteQuoteWords(
  scope: BusinessScope,
  siteQuoteId: string,
  how: Redaction,
): Promise<boolean> {
  const mine = and(eq(siteQuotes.businessId, scope.businessId), eq(siteQuotes.id, siteQuoteId));
  const [row] = await scope.tx
    .select({
      description: siteQuotes.description,
      videoWords: siteQuotes.videoWords,
      status: siteQuotes.status,
    })
    .from(siteQuotes)
    .where(mine)
    .for('update');
  const inFlight = row?.status === 'filming' || row?.status === 'pricing';
  if (!row || (!inFlight && !isWords(row.description) && !isWords(row.videoWords))) return false;
  await scope.tx
    .update(siteQuotes)
    .set({
      description: row.description == null ? null : ERASED_WORDS,
      videoWords: row.videoWords == null ? null : ERASED_WORDS,
      ...(inFlight ? { status: 'with_ben' as const, benReason: 'outside' as const } : {}),
    })
    .where(mine);
  await record(scope, 'site_quote.redacted', siteQuoteId, how, true);
  return true;
}

/**
 * A completion loses what is the customer's: their reason for not being happy, in their words, and
 * the notes on getting into their home. The verdict, the sign-offs and the handyman's own record of
 * the work (snags, extras) stay: see erasure.ts for why.
 */
export async function redactJobCompletion(
  scope: BusinessScope,
  completionId: string,
  how: Redaction,
): Promise<boolean> {
  const mine = and(eq(jobCompletions.businessId, scope.businessId), eq(jobCompletions.id, completionId));
  const [row] = await scope.tx
    .select({ reason: jobCompletions.reason, accessNotes: jobCompletions.accessNotes })
    .from(jobCompletions)
    .where(mine)
    .for('update');
  if (!row || (!isWords(row.reason) && !isWords(row.accessNotes))) return false;
  // Replaced, not emptied: the row's checks need a reason beside `not_happy` and something reported.
  await scope.tx
    .update(jobCompletions)
    .set({
      reason: row.reason == null ? null : ERASED_WORDS,
      accessNotes: row.accessNotes == null ? null : ERASED_WORDS,
    })
    .where(mine);
  await record(scope, 'job.completion_redacted', completionId, how, true);
  return true;
}

/** A quote version's prose goes, through the one writer of quote rows; its amounts and lines stay. */
export function redactQuoteWords(scope: BusinessScope, versionId: string, how: Redaction): Promise<boolean> {
  return redactQuoteVersionWords(scope, versionId, { ...how, erasedWords: ERASED_WORDS });
}

/** A message's words, subject, attachment labels and filled-in lines go; who, when and how stay. */
export async function redactTurn(scope: BusinessScope, turnId: string, how: Redaction): Promise<boolean> {
  const [row] = await scope.tx
    .update(turns)
    .set({
      body: '',
      callSummary: null,
      subject: null,
      media: [],
      lines: [],
      recoveryDiagnostic: null,
      routerQuestions: [],
      redactedAt: how.now,
    })
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId), isNull(turns.redactedAt)))
    .returning({ id: turns.id });
  if (!row) return false;
  await record(scope, 'turn.redacted', row.id, how);
  return true;
}

/** A message kept because intake failed loses its sender, words, profile name and attachments. */
export async function redactInboundReceipt(
  scope: BusinessScope,
  receiptId: string,
  how: Redaction,
): Promise<boolean> {
  const [row] = await scope.tx
    .update(inboundReceipts)
    .set({ sender: null, body: '', profileName: null, media: [], redactedAt: how.now })
    .where(
      and(
        eq(inboundReceipts.businessId, scope.businessId),
        eq(inboundReceipts.id, receiptId),
        isNull(inboundReceipts.redactedAt),
      ),
    )
    .returning({ id: inboundReceipts.id });
  if (!row) return false;
  await record(scope, 'inbound_receipt.redacted', row.id, how);
  return true;
}

/** A kept staff email loses its addresses, subject, words and attachment list; the row and its time stay. */
export async function redactEmailLog(
  scope: BusinessScope,
  emailId: string,
  how: Redaction,
): Promise<boolean> {
  const [row] = await scope.tx
    .update(emailLog)
    .set({
      fromAddress: null,
      fromName: null,
      toAddresses: [],
      ccAddresses: [],
      subject: null,
      bodyText: null,
      messageId: null,
      attachments: [],
      redactedAt: how.now,
    })
    .where(
      and(eq(emailLog.businessId, scope.businessId), eq(emailLog.id, emailId), isNull(emailLog.redactedAt)),
    )
    .returning({ id: emailLog.id });
  if (!row) return false;
  await record(scope, 'email_log.redacted', row.id, how);
  return true;
}

/**
 * The desk's record of a conversation keeps its shape and loses its words, and the file is closed so
 * the desk never writes to it again.
 */
export async function redactCaseFile(
  scope: BusinessScope,
  caseFileId: string,
  how: Redaction,
): Promise<boolean> {
  const [found] = await scope.tx
    .select({ record: caseFiles.record, revision: caseFiles.revision })
    .from(caseFiles)
    .where(
      and(
        eq(caseFiles.businessId, scope.businessId),
        eq(caseFiles.id, caseFileId),
        isNull(caseFiles.redactedAt),
      ),
    )
    .for('update');
  if (!found) return false;
  await scope.tx
    .update(caseFiles)
    .set({
      record: redactWords(found.record) as Record<string, unknown>,
      isOpen: false,
      revision: found.revision + 1,
      redactedAt: how.now,
      updatedAt: how.now,
    })
    .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.id, caseFileId)));
  await record(scope, 'casefile.redacted', caseFileId, how);
  return true;
}

/**
 * Mark a document's file as gone. The caller deletes the file from the store first: a delete that
 * fails leaves the row unmarked, so the next attempt tries again, and deleting a file already gone is
 * not an error.
 */
export async function markDocumentErased(
  scope: BusinessScope,
  documentId: string,
  how: Redaction,
): Promise<boolean> {
  const [row] = await scope.tx
    .update(documents)
    .set({ erasedAt: how.now, describedByRunId: null })
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.id, documentId),
        isNull(documents.erasedAt),
      ),
    )
    .returning({ id: documents.id });
  if (!row) return false;
  await record(scope, 'document.erased', row.id, how);
  return true;
}

/** What the assignee heard before a bridged call (the customer's name and area) goes. */
export async function redactBridgeWhisper(
  scope: BusinessScope,
  bridgeId: string,
  how: Redaction,
): Promise<boolean> {
  const [row] = await scope.tx
    .update(bridgeCalls)
    .set({ whisper: '', redactedAt: how.now })
    .where(
      and(
        eq(bridgeCalls.businessId, scope.businessId),
        eq(bridgeCalls.id, bridgeId),
        isNull(bridgeCalls.redactedAt),
      ),
    )
    .returning({ id: bridgeCalls.id });
  if (!row) return false;
  await record(scope, 'bridge.redacted', row.id, how);
  return true;
}

/** The note Ben wrote closing a card about the person goes; the card and its outcome stay. */
export async function redactExceptionNote(
  scope: BusinessScope,
  exceptionId: string,
  how: Redaction,
): Promise<boolean> {
  const [row] = await scope.tx
    .update(exceptions)
    .set({ resolutionNote: null })
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.id, exceptionId),
        isNotNull(exceptions.resolutionNote),
      ),
    )
    .returning({ id: exceptions.id });
  if (!row) return false;
  await record(scope, 'exception.redacted', row.id, how);
  return true;
}

/** A model's one-line rationale for a decision on the person's case goes; the decision and its event stay. */
export async function redactDecisionRationale(
  scope: BusinessScope,
  decisionId: string,
  how: Redaction,
): Promise<boolean> {
  const [row] = await scope.tx
    .update(decisionRationales)
    .set({ rationale: '', redactedAt: how.now })
    .where(
      and(
        eq(decisionRationales.businessId, scope.businessId),
        eq(decisionRationales.id, decisionId),
        isNull(decisionRationales.redactedAt),
      ),
    )
    .returning({ id: decisionRationales.id });
  if (!row) return false;
  await record(scope, 'agent.rationale_redacted', row.id, how);
  return true;
}

const STRUCTURAL_KEYS = new Set([
  'id',
  'personId',
  'partyId',
  'customerId',
  'jobId',
  'turnId',
  'runId',
  'mediaId',
  'at',
  'openedAt',
  'updatedAt',
  'since',
  'stage',
  'direction',
  'channel',
  'kind',
]);

export function redactWords(value: unknown, key?: string): unknown {
  if (key === 'context') return null;
  if (typeof value === 'string')
    return value === '' || (key !== undefined && STRUCTURAL_KEYS.has(key)) ? value : ERASED_WORDS;
  if (Array.isArray(value)) return value.map((item) => redactWords(item, key));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactWords(v, k)]));
  return value;
}

/**
 * A Feed post of the customer's job leaves the Feed and loses what came from them: its title, its
 * lines and its photos and videos (whose files go with their documents). The handymen's guesses and
 * comments stay, naming no customer.
 */
export async function redactFeedPost(scope: BusinessScope, postId: string, how: Redaction): Promise<boolean> {
  const mine = and(eq(feedPosts.businessId, scope.businessId), eq(feedPosts.id, postId));
  const [row] = await scope.tx
    .select({ status: feedPosts.status, parts: feedPosts.parts, redactedAt: feedPosts.redactedAt })
    .from(feedPosts)
    .where(mine)
    .for('update');
  if (!row || row.redactedAt) return false;
  await scope.tx
    .update(feedPosts)
    .set({
      title: ERASED_WORDS,
      body: null,
      parts: row.parts.map(({ insteadOf }) => ({
        title: ERASED_WORDS,
        ...(insteadOf === undefined ? {} : { insteadOf }),
      })),
      media: [],
      redactedAt: how.now,
      ...(row.status === 'live'
        ? {
            status: 'taken_down' as const,
            takenDownReason: 'erasure' as const,
            takenDownBy: how.actor,
            takenDownAt: how.now,
          }
        : {}),
    })
    .where(mine);
  if (row.status === 'live')
    await appendEvent(scope, {
      type: 'feed_post.taken_down',
      actor: how.actor,
      subjectId: postId,
      payload: { reason: 'erasure' },
      idempotencyKey: `feed_post.taken_down:${postId}`,
      occurredAt: how.now,
    });
  await record(scope, 'feed_post.redacted', postId, how);
  return true;
}
