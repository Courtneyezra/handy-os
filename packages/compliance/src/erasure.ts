/**
 * ERASURE: a verified request to erase a customer's personal data.
 *
 * The request is recorded first (`erasure.requested`), so there is a record that it was asked even
 * if carrying it out fails half way. Then the stored files go: every photo, video, call recording and
 * transcript of theirs is deleted from the file store. Then, in one transaction, every row holding
 * their words or contact details is redacted in place (redact.ts) and the request is completed with
 * counts of what was redacted and what was kept (`erasure.completed`). Running it again finishes a
 * request that failed part way and changes nothing that is already done.
 *
 * What is kept, and why. Invoices, payments, the ledger, quotes and their PDFs, safety certificates
 * and receipts are kept for the legal obligation to keep financial and job records (six years, HMRC
 * and the limitation period); the job rows keep their ids, stages and prices and lose the property
 * address unless another party is linked to that property. The event record is untouched: it never
 * held personal data.
 *
 * What is refused. A party who is a handyman or a member of staff (their records carry tax and pay
 * obligations: by hand, with the adviser), and a customer with work in hand (accepted, booked, in
 * progress or awaiting sign-off), including an open payable checkout. Eligibility is rechecked
 * under locks before any file deletion and before redaction; checkout admission shares the locks
 * and refuses an unfinished erasure or an erased party. Erasure does not cancel a checkout.
 *
 * Proved by the V1 journey `erasure-request-forgets-the-customer` and erasure.test.ts.
 */
import type { Actor, ErasureVerification } from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { and, desc, eq, inArray, isNotNull, isNull, notInArray, or } from 'drizzle-orm';
import {
  eraseIdentifier,
  erasePartyName,
  markDocumentErased,
  redactBridgeWhisper,
  redactCaseFile,
  redactDecisionRationale,
  redactExceptionNote,
  redactProperty,
  redactTurn,
  redactJobTimeframe,
  type Redaction,
} from './redact';

const {
  bridgeCalls,
  calls,
  checkouts,
  caseFiles,
  contractorProfiles,
  conversations,
  decisionRationales,
  documents,
  erasureRequests,
  exceptions,
  invoices,
  jobs,
  maskedSessions,
  parties,
  partyIdentifiers,
  properties,
  quotes,
  roleAssignments,
  turns,
} = schema;

/** Where a file is deleted from. The object store (@handy-os/money) is one. */
export interface FileEraser {
  /** Remove the file for good. Removing one already gone is not an error. */
  delete(storageKey: string): Promise<void>;
}

/**
 * Documents kept for a legal obligation: the financial and job record. A price photo backs money paid
 * back to the handyman, as a receipt does.
 */
export const KEPT_DOCUMENT_KINDS = [
  'invoice_pdf',
  'quote_pdf',
  'certificate',
  'receipt',
  'price_photo',
] as const;

/** Job stages at which work is in hand: an erasure waits until it is done. */
const WORK_IN_HAND = ['accepted', 'scheduled', 'in_progress', 'verifying'] as const;

/** Roles that make a party more than a customer. */
const NOT_A_CUSTOMER = ['owner', 'admin', 'operator', 'contractor'] as const;

export interface ErasureAsk {
  partyId: string;
  verifiedBy: ErasureVerification;
  /** The person carrying it out. */
  by: Actor;
  now: Date;
}

export type ErasureOutcome =
  | {
      outcome: 'erased';
      requestId: string;
      redacted: Record<string, number>;
      kept: Record<string, number>;
    }
  | { outcome: 'refused'; reason: 'not_found' | 'not_a_customer' | 'work_in_hand' };

interface Subject {
  requestId: string;
  partyIds: string[];
  files: Array<{ id: string; storageKey: string }>;
}

/** Erase a customer's personal data. See the file comment for what goes, what stays and why. */
export async function eraseParty(
  db: Database,
  context: BusinessContext,
  ask: ErasureAsk,
  deps: { files: FileEraser },
): Promise<ErasureOutcome> {
  const opened = await withBusiness(db, context, (scope) => openRequest(scope, ask));
  if ('outcome' in opened) return opened;

  return withBusiness(db, context, async (scope) => {
    const refusal = await eligibility(scope, opened.partyIds);
    if (refusal) return refusal;
    const subject = { ...opened, files: await filesOf(scope, opened.partyIds) };
    for (const file of subject.files) {
      const [current] = await scope.tx
        .select()
        .from(documents)
        .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, file.id)))
        .for('update');
      if (current && !current.erasedAt) {
        await deps.files.delete(current.storageKey);
        if (current.kind === 'customer_photo' || current.kind === 'customer_video')
          await deps.files.delete(`${scope.businessId}/customer-media/${current.id}`);
      }
    }
    return completeRequest(scope, ask, subject);
  });
}

async function openRequest(
  scope: BusinessScope,
  ask: ErasureAsk,
): Promise<Omit<Subject, 'files'> | ErasureOutcome> {
  const { tx, businessId } = scope;
  const [party] = await tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.businessId, businessId), eq(parties.id, ask.partyId)));
  if (!party) return { outcome: 'refused', reason: 'not_found' };

  // Everyone merged into them is them.
  const merged = await tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.businessId, businessId), eq(parties.mergedIntoPartyId, ask.partyId)));
  const partyIds = [ask.partyId, ...merged.map((row) => row.id)];

  const refusal = await eligibility(scope, partyIds);
  if (refusal) return refusal;

  // A request that failed part way is finished, not asked again.
  const [unfinished] = await tx
    .select({ id: erasureRequests.id })
    .from(erasureRequests)
    .where(
      and(
        eq(erasureRequests.businessId, businessId),
        eq(erasureRequests.partyId, ask.partyId),
        isNull(erasureRequests.completedAt),
      ),
    )
    .orderBy(desc(erasureRequests.requestedAt))
    .limit(1);
  let requestId = unfinished?.id;
  if (!requestId) {
    const [row] = await tx
      .insert(erasureRequests)
      .values({
        businessId,
        partyId: ask.partyId,
        requestedBy: ask.by,
        verifiedBy: ask.verifiedBy,
        requestedAt: ask.now,
      })
      .returning({ id: erasureRequests.id });
    requestId = row!.id;
    await appendEvent(scope, {
      type: 'erasure.requested',
      actor: ask.by,
      subjectId: requestId,
      payload: { partyId: ask.partyId, verifiedBy: ask.verifiedBy },
      idempotencyKey: `erasure.requested:${requestId}`,
      partyId: ask.partyId,
      occurredAt: ask.now,
    });
  }

  return { requestId, partyIds };
}

async function eligibility(
  scope: BusinessScope,
  partyIds: string[],
): Promise<Extract<ErasureOutcome, { outcome: 'refused' }> | null> {
  const { tx, businessId } = scope;
  const work = await tx
    .select({ id: jobs.id, stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, businessId), inArray(jobs.customerPartyId, partyIds)))
    .orderBy(jobs.id)
    .for('update');
  const people = await tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.businessId, businessId), inArray(parties.id, partyIds)))
    .orderBy(parties.id)
    .for('update');
  if (people.length !== partyIds.length) return { outcome: 'refused', reason: 'not_found' };
  const roles = await tx
    .select({ role: roleAssignments.role, revokedAt: roleAssignments.revokedAt })
    .from(roleAssignments)
    .where(and(eq(roleAssignments.businessId, businessId), inArray(roleAssignments.partyId, partyIds)))
    .orderBy(roleAssignments.id)
    .for('update');
  const profiles = await tx
    .select({ id: contractorProfiles.id })
    .from(contractorProfiles)
    .where(and(eq(contractorProfiles.businessId, businessId), inArray(contractorProfiles.partyId, partyIds)))
    .orderBy(contractorProfiles.id)
    .for('update');
  if (
    roles.some((role) => role.revokedAt === null && NOT_A_CUSTOMER.some((name) => name === role.role)) ||
    profiles.length
  )
    return { outcome: 'refused', reason: 'not_a_customer' };
  const [payable] = work.length
    ? await tx
        .select({ id: checkouts.id })
        .from(checkouts)
        .where(
          and(
            eq(checkouts.businessId, businessId),
            inArray(
              checkouts.jobId,
              work.map((job) => job.id),
            ),
            eq(checkouts.status, 'open'),
          ),
        )
        .limit(1)
    : [];
  if (payable) return { outcome: 'refused', reason: 'work_in_hand' };
  if (work.some((job) => WORK_IN_HAND.some((stage) => stage === job.stage)))
    return { outcome: 'refused', reason: 'work_in_hand' };
  return null;
}

/** Their stored files still to delete: what they sent, and the recordings and transcripts of their calls. */
async function filesOf(
  scope: BusinessScope,
  partyIds: string[],
): Promise<Array<{ id: string; storageKey: string }>> {
  const { tx, businessId } = scope;
  const recordings = await tx
    .select({ id: calls.recordingDocumentId })
    .from(calls)
    .where(
      and(
        eq(calls.businessId, businessId),
        or(
          inArray(calls.partyId, partyIds),
          inArray(
            calls.turnId,
            tx
              .select({ id: turns.id })
              .from(turns)
              .where(
                and(
                  eq(turns.businessId, businessId),
                  inArray(
                    turns.jobId,
                    tx
                      .select({ id: maskedSessions.jobId })
                      .from(maskedSessions)
                      .where(
                        and(
                          eq(maskedSessions.businessId, businessId),
                          inArray(maskedSessions.customerPartyId, partyIds),
                        ),
                      ),
                  ),
                ),
              ),
          ),
        ),
        isNotNull(calls.recordingDocumentId),
      ),
    );
  const bridged = await tx
    .select({ recording: bridgeCalls.recordingDocumentId, transcript: bridgeCalls.transcriptDocumentId })
    .from(bridgeCalls)
    .where(and(eq(bridgeCalls.businessId, businessId), inArray(bridgeCalls.customerPartyId, partyIds)));
  const callDocuments = [
    ...recordings.map((row) => row.id),
    ...bridged.flatMap((row) => [row.recording, row.transcript]),
  ].filter((id): id is string => id !== null);
  return tx
    .select({ id: documents.id, storageKey: documents.storageKey })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, businessId),
        isNull(documents.erasedAt),
        notInArray(documents.kind, [...KEPT_DOCUMENT_KINDS]),
        callDocuments.length
          ? or(inArray(documents.partyId, partyIds), inArray(documents.id, callDocuments))
          : inArray(documents.partyId, partyIds),
      ),
    );
}

async function completeRequest(
  scope: BusinessScope,
  ask: ErasureAsk,
  subject: Subject,
): Promise<ErasureOutcome> {
  const { tx, businessId } = scope;
  const { partyIds, requestId } = subject;
  const refusal = await eligibility(scope, partyIds);
  if (refusal) return refusal;
  const how: Redaction = { reason: 'erasure', requestId, actor: ask.by, now: ask.now };
  const redacted: Record<string, number> = {};
  const count = async (kind: string, ids: string[], redact: (id: string) => Promise<boolean>) => {
    let n = 0;
    for (const id of ids) if (await redact(id)) n += 1;
    redacted[kind] = (redacted[kind] ?? 0) + n;
  };
  const ids = (rows: Array<{ id: string }>) => rows.map((row) => row.id);

  const identifiers = await tx
    .select({ id: partyIdentifiers.id })
    .from(partyIdentifiers)
    .where(and(eq(partyIdentifiers.businessId, businessId), inArray(partyIdentifiers.partyId, partyIds)));
  const identifierIds = ids(identifiers);
  const theirConversations = ids(
    await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.businessId, businessId), inArray(conversations.partyId, partyIds))),
  );
  const jobRows = await tx
    .select({ id: jobs.id, propertyId: jobs.propertyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, businessId), inArray(jobs.customerPartyId, partyIds)));
  const theirJobs = ids(jobRows);
  await count('jobs', theirJobs, (id) => redactJobTimeframe(scope, id, how));
  const servicePropertyIds = jobRows.flatMap((job) => (job.propertyId ? [job.propertyId] : []));

  const turnsOf = or(
    inArray(
      turns.jobId,
      tx
        .select({ id: maskedSessions.jobId })
        .from(maskedSessions)
        .where(
          and(eq(maskedSessions.businessId, businessId), inArray(maskedSessions.customerPartyId, partyIds)),
        ),
    ),
    theirConversations.length ? inArray(turns.conversationId, theirConversations) : undefined,
    identifierIds.length ? inArray(turns.partyIdentifierId, identifierIds) : undefined,
  );
  const theirTurns = turnsOf
    ? await tx
        .select({ id: turns.id })
        .from(turns)
        .where(and(eq(turns.businessId, businessId), isNull(turns.redactedAt), turnsOf))
    : [];
  await count('turns', ids(theirTurns), (id) => redactTurn(scope, id, how));

  const files = await tx
    .select({ id: caseFiles.id })
    .from(caseFiles)
    .where(
      and(
        eq(caseFiles.businessId, businessId),
        isNull(caseFiles.redactedAt),
        theirConversations.length
          ? or(inArray(caseFiles.partyId, partyIds), inArray(caseFiles.conversationId, theirConversations))
          : inArray(caseFiles.partyId, partyIds),
      ),
    );
  await count('case_files', ids(files), (id) => redactCaseFile(scope, id, how));

  // What an agent wrote about their cases. Every case of theirs, redacted or not: a retried erasure
  // finds the case files already done and must still reach a rationale left behind.
  const theirCases = ids(
    await tx
      .select({ id: caseFiles.id })
      .from(caseFiles)
      .where(
        and(
          eq(caseFiles.businessId, businessId),
          theirConversations.length
            ? or(inArray(caseFiles.partyId, partyIds), inArray(caseFiles.conversationId, theirConversations))
            : inArray(caseFiles.partyId, partyIds),
        ),
      ),
  );
  const allTheirTurns = turnsOf
    ? await tx
        .select({ id: turns.id })
        .from(turns)
        .where(and(eq(turns.businessId, businessId), turnsOf))
    : [];
  const rationales =
    theirCases.length || allTheirTurns.length
      ? await tx
          .select({ id: decisionRationales.id })
          .from(decisionRationales)
          .where(
            and(
              eq(decisionRationales.businessId, businessId),
              isNull(decisionRationales.redactedAt),
              or(
                theirCases.length ? inArray(decisionRationales.caseFileId, theirCases) : undefined,
                allTheirTurns.length ? inArray(decisionRationales.turnId, ids(allTheirTurns)) : undefined,
              ),
            ),
          )
      : [];
  await count('decision_rationales', ids(rationales), (id) => redactDecisionRationale(scope, id, how));

  await count('documents', ids(subject.files), (id) => markDocumentErased(scope, id, how));

  const bridges = await tx
    .select({ id: bridgeCalls.id })
    .from(bridgeCalls)
    .where(and(eq(bridgeCalls.businessId, businessId), inArray(bridgeCalls.customerPartyId, partyIds)));
  await count('bridge_calls', ids(bridges), (id) => redactBridgeWhisper(scope, id, how));

  const linkedProperties = await tx
    .select({
      id: properties.id,
      ownerPartyId: properties.ownerPartyId,
      managingPartyId: properties.managingPartyId,
    })
    .from(properties)
    .where(
      and(
        eq(properties.businessId, businessId),
        or(
          inArray(properties.ownerPartyId, partyIds),
          inArray(properties.managingPartyId, partyIds),
          servicePropertyIds.length ? inArray(properties.id, servicePropertyIds) : undefined,
        ),
      ),
    )
    .for('update');
  const otherJobs = linkedProperties.length
    ? await tx
        .select({ propertyId: jobs.propertyId })
        .from(jobs)
        .where(
          and(
            eq(jobs.businessId, businessId),
            inArray(jobs.propertyId, ids(linkedProperties)),
            notInArray(jobs.customerPartyId, partyIds),
          ),
        )
    : [];
  const sharedIds = new Set(otherJobs.map((job) => job.propertyId));
  const sharedProperties = linkedProperties.filter(
    (property) =>
      sharedIds.has(property.id) ||
      (property.ownerPartyId !== null && !partyIds.includes(property.ownerPartyId)) ||
      (property.managingPartyId !== null && !partyIds.includes(property.managingPartyId)),
  );
  const keptPropertyIds = new Set(ids(sharedProperties));
  await count(
    'properties',
    ids(linkedProperties).filter((id) => !keptPropertyIds.has(id)),
    (id) => redactProperty(scope, id, how),
  );

  const cardsOf = or(
    theirConversations.length ? inArray(exceptions.conversationId, theirConversations) : undefined,
    theirJobs.length ? inArray(exceptions.jobId, theirJobs) : undefined,
  );
  const cards = cardsOf
    ? await tx
        .select({ id: exceptions.id })
        .from(exceptions)
        .where(and(eq(exceptions.businessId, businessId), isNotNull(exceptions.resolutionNote), cardsOf))
    : [];
  await count('exceptions', ids(cards), (id) => redactExceptionNote(scope, id, how));

  await count('party_identifiers', identifierIds, (id) => eraseIdentifier(scope, id, how));
  await count('parties', partyIds, (id) => erasePartyName(scope, id, how));

  const kept: Record<string, number> = {
    properties: sharedProperties.length,
    jobs: theirJobs.length,
    quotes: theirJobs.length
      ? (
          await tx
            .select({ id: quotes.id })
            .from(quotes)
            .where(and(eq(quotes.businessId, businessId), inArray(quotes.jobId, theirJobs)))
        ).length
      : 0,
    invoices: (
      await tx
        .select({ id: invoices.id })
        .from(invoices)
        .where(and(eq(invoices.businessId, businessId), inArray(invoices.customerPartyId, partyIds)))
    ).length,
    documents: (
      await tx
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(
            eq(documents.businessId, businessId),
            inArray(documents.partyId, partyIds),
            inArray(documents.kind, [...KEPT_DOCUMENT_KINDS]),
          ),
        )
    ).length,
  };

  await tx
    .update(erasureRequests)
    .set({ completedAt: ask.now, summary: { redacted, kept } })
    .where(and(eq(erasureRequests.businessId, businessId), eq(erasureRequests.id, requestId)));
  await appendEvent(scope, {
    type: 'erasure.completed',
    actor: ask.by,
    subjectId: requestId,
    payload: { redacted, kept },
    idempotencyKey: `erasure.completed:${requestId}`,
    partyId: ask.partyId,
    occurredAt: ask.now,
  });
  return { outcome: 'erased', requestId, redacted, kept };
}
