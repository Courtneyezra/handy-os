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
import { and, eq, isNotNull, isNull } from 'drizzle-orm';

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
    | 'property.redacted'
    | 'turn.redacted'
    | 'casefile.redacted'
    | 'document.erased'
    | 'bridge.redacted'
    | 'exception.redacted'
    | 'agent.rationale_redacted'
  >,
  subjectId: string,
  how: Redaction,
): Promise<void> {
  await appendEvent(scope, {
    type,
    actor: how.actor,
    subjectId,
    payload: { reason: how.reason, ...(how.requestId ? { requestId: how.requestId } : {}) },
    idempotencyKey: `${type}:${subjectId}`,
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

export async function redactJobTimeframe(
  scope: BusinessScope,
  jobId: string,
  how: Redaction,
): Promise<boolean> {
  const mine = and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId));
  const [job] = await scope.tx
    .select({ timeframe: schema.jobs.customerTimeframe, scope: schema.jobs.scope })
    .from(schema.jobs)
    .where(mine)
    .for('update');
  if (!job) return false;
  const jobScope = job.scope as Record<string, unknown>;
  if (
    (!job.timeframe || job.timeframe.label === ERASED_WORDS) &&
    !Object.hasOwn(jobScope, 'originalCustomerTimeframe')
  )
    return false;
  const remaining = { ...jobScope };
  delete remaining.originalCustomerTimeframe;
  await scope.tx
    .update(schema.jobs)
    .set({
      scope: remaining,
      customerTimeframe: job.timeframe ? { ...job.timeframe, label: ERASED_WORDS } : null,
    })
    .where(mine);
  await record(scope, 'job.redacted', jobId, how);
  return true;
}

/** A message's words, subject, attachment labels and filled-in lines go; who, when and how stay. */
export async function redactTurn(scope: BusinessScope, turnId: string, how: Redaction): Promise<boolean> {
  const [row] = await scope.tx
    .update(turns)
    .set({ body: '', subject: null, media: [], lines: [], recoveryDiagnostic: null, redactedAt: how.now })
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId), isNull(turns.redactedAt)))
    .returning({ id: turns.id });
  if (!row) return false;
  await record(scope, 'turn.redacted', row.id, how);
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
