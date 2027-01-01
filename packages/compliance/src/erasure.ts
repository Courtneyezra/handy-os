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
 * Where the job's own records hold free text, the line is drawn by whose words they are and what
 * the kept record needs:
 *
 *   goes   the days a tenant said they were in, on the repairs they reported, which are theirs as
 *          much as their landlord's: everything below applies to those jobs too.
 *   goes   the days a tenant said they were in, on a landlord's own job they were only noted on for
 *          the visit (`job.tenant_noted`). The rest of that job is the landlord's and stays: its
 *          title and scope, its quotes' words, its completions, its Feed post, Ben's notes on its
 *          cards and the payer named on its quote.
 *   goes   the job's title and the words of its scope (summary, and each line's title, detail,
 *          assumptions and exclusions): the customer's description of their home and the work,
 *          taken down before anything was sold. The lines keep their ids and categories.
 *   goes   a quote version's explanation, open questions, messaging and the handyman's
 *          clarification: prose about the customer's situation, which no amount depends on.
 *   goes   what a handyman said and typed about work he quoted on site (a site quote's description and
 *          video words), which the recording's own job text already echoes; the quote's lines stay.
 *   goes   a completion's reason (the customer's own words on why they were not happy) and its
 *          access notes (how to get into their home, as the property's own access notes go).
 *   goes   their jobs' posts in the handymen's Feed: taken down, with the title, lines and media
 *          they held. The handymen's own guesses and comments on them stay, naming no customer.
 *   goes   a home visit's notes, added room names and photos, for the landlord and for whoever rented
 *          the home when it was made; the landlord's booked visits leave the diary and their report
 *          links stop.
 *   goes   the office's notes on them, and on a home whose address goes. A home another party is
 *          linked to keeps its notes, as it keeps its address.
 *   goes   an erased landlord's saved card, with their plan: it ends at once, nothing more is taken
 *          and a month still owed is dropped. What they paid stays with the ledger.
 *   stays  a quote's lines as they were sold (description, time, price, the customer's answer) and
 *          every amount on the version: this is what was sold and for how much, the same record the
 *          invoice carries, kept six years.
 *   stays  a completion's verdict, sign-offs, snags and extras: the handyman's record of the work
 *          done and left to do, which is what the business answers a workmanship claim from inside
 *          the limitation period. With the name, numbers and address gone it names nobody.
 *   stays  a handyman's words, video and photos of extra or changed work he found, what was heard on
 *          the video, Handy's questions with his answers, and what the customer was shown when they
 *          answered: the record of why the work was priced and what was agreed.
 *
 * What is refused. A party who is a handyman or a member of staff (their records carry tax and pay
 * obligations: by hand, with the adviser), and a customer with work in hand (accepted, booked, in
 * progress or awaiting sign-off), including an open payable checkout. A tenant waits the same way
 * for a repair they reported and for a landlord's job they are noted on: the visit is arranged with
 * them, and an erased contact could not be told of it. Eligibility is rechecked
 * under locks before any file deletion and before redaction; checkout admission shares the locks
 * and refuses an unfinished erasure or an erased party. Erasure does not cancel a checkout.
 *
 * Proved by the V1 journey `erasure-request-forgets-the-customer` and erasure.test.ts.
 */
import {
  copyNamesOfKind,
  imageVariantStorageKey,
  type Actor,
  type ErasureVerification,
} from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  tenantWasNoted,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { endTenancy, revokeLandlordLink } from '@handy-os/identity';
import { endPlansForErasure } from '@handy-os/money';
import { clearVisitUpkeep, revokeVisitReportLink, unbookHomeVisit } from '@handy-os/scheduling';
import { and, desc, eq, inArray, isNotNull, isNull, like, notInArray, or, sql } from 'drizzle-orm';
import {
  redactHomeIssue,
  redactHomeVisitCheck,
  redactLandlordNote,
  redactNote,
  redactTenancy,
  eraseIdentifier,
  erasePartyName,
  markDocumentErased,
  redactBridgeWhisper,
  redactCaseFile,
  redactDecisionRationale,
  redactExceptionNote,
  redactSpamTag,
  redactFeedPost,
  redactJob,
  redactJobCompletion,
  redactObjectiveTitle,
  redactHomeItem,
  redactHomePlace,
  redactProperty,
  redactQuoteWords,
  redactSiteQuoteWords,
  redactTenantDays,
  redactTurn,
  redactInboundReceipt,
  redactEmailLog,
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
  growthDrafts,
  documents,
  erasureRequests,
  exceptions,
  feedPosts,
  invoices,
  jobCompletions,
  jobs,
  maskedSessions,
  objectives,
  parties,
  partyIdentifiers,
  spamTags,
  inboundReceipts,
  emailLog,
  properties,
  quoteVersions,
  quotes,
  roleAssignments,
  turns,
  landlords,
  homeItems,
  homePlaces,
  landlordNotes,
  notes,
  tenancies,
  homeVisits,
  homeIssues,
  homeVisitChecks,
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
        // A file's web-sized copies go with it; an absent one is not an error.
        for (const name of copyNamesOfKind(current.kind))
          await deps.files.delete(imageVariantStorageKey(current.storageKey, name));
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

/** The jobs they pay for, and those they are the tenant on: work in hand on any of them holds an erasure. */
const jobsOf = (partyIds: string[]) =>
  or(inArray(schema.jobs.customerPartyId, partyIds), inArray(schema.jobs.tenantPartyId, partyIds));

/**
 * Of the jobs they pay for or are the tenant on, those whose words are theirs (`theirs`: what they
 * pay for and the repairs they reported), and the landlord's own jobs they were only noted on for the
 * visit (`noted`), where nothing but the days they gave is theirs.
 */
async function jobsByOwner(scope: BusinessScope, partyIds: string[]) {
  const rows = await scope.tx
    .select({
      id: jobs.id,
      propertyId: jobs.propertyId,
      objectiveId: jobs.objectiveId,
      customerPartyId: jobs.customerPartyId,
      payerPartyId: jobs.payerPartyId,
    })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), jobsOf(partyIds)));
  const theirs: typeof rows = [];
  const noted: string[] = [];
  for (const job of rows) {
    if (!partyIds.includes(job.customerPartyId) && (await tenantWasNoted(scope, job.id))) noted.push(job.id);
    else theirs.push(job);
  }
  return { theirs, noted };
}

async function eligibility(
  scope: BusinessScope,
  partyIds: string[],
): Promise<Extract<ErasureOutcome, { outcome: 'refused' }> | null> {
  const { tx, businessId } = scope;
  const work = await tx
    .select({ id: jobs.id, stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, businessId), jobsOf(partyIds)))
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

/**
 * The visits an erasure reaches: those to their homes as a landlord, and those made to a home while
 * they rented it.
 */
async function visitsReached(scope: BusinessScope, partyIds: string[]) {
  const { tx, businessId } = scope;
  const theirs = await tx
    .select({ id: homeVisits.id, status: homeVisits.status, startedAt: homeVisits.startedAt })
    .from(homeVisits)
    .innerJoin(
      landlords,
      and(eq(landlords.businessId, homeVisits.businessId), eq(landlords.id, homeVisits.landlordId)),
    )
    .where(and(eq(homeVisits.businessId, businessId), inArray(landlords.partyId, partyIds)));
  const rented = await tx
    .selectDistinct({ id: homeVisits.id })
    .from(homeVisits)
    .innerJoin(
      tenancies,
      and(eq(tenancies.businessId, homeVisits.businessId), eq(tenancies.propertyId, homeVisits.propertyId)),
    )
    .where(
      and(
        eq(homeVisits.businessId, businessId),
        inArray(tenancies.tenantPartyId, partyIds),
        sql`${homeVisits.startedAt} >= ${tenancies.startedAt} and (${tenancies.endedAt} is null or ${homeVisits.startedAt} <= ${tenancies.endedAt})`,
      ),
    );
  return { theirs, ids: [...new Set([...theirs, ...rented].map((visit) => visit.id))] };
}

/** The photos and room clips taken on those visits, attached to a room or not. */
async function visitPhotos(scope: BusinessScope, partyIds: string[]): Promise<string[]> {
  const { ids } = await visitsReached(scope, partyIds);
  if (!ids.length) return [];
  const checks = await scope.tx
    .select({
      photo: homeVisitChecks.photoId,
      before: homeVisitChecks.beforeId,
      after: homeVisitChecks.afterId,
      video: homeVisitChecks.videoId,
    })
    .from(homeVisitChecks)
    .where(and(eq(homeVisitChecks.businessId, scope.businessId), inArray(homeVisitChecks.visitId, ids)));
  // A clip replaced after someone walked into shot, or uploaded and never attached, is no longer on a
  // check, so every document under each visit's storage prefix goes too.
  const stored = await scope.tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        or(...ids.map((id) => like(documents.storageKey, `${scope.businessId}/home-visit/${id}/%`))),
      ),
    );
  return [
    ...checks.flatMap((check) => [check.photo, check.before, check.after, check.video]),
    ...stored.map((row) => row.id),
  ].filter((id): id is string => id !== null);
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
  const mailFiles = (await keptEmailsOf(scope, partyIds)).flatMap((row) =>
    row.attachments.flatMap((file) => (file.documentId ? [file.documentId] : [])),
  );
  const alsoTheirs = [...callDocuments, ...mailFiles, ...(await visitPhotos(scope, partyIds))];
  return tx
    .select({ id: documents.id, storageKey: documents.storageKey })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, businessId),
        isNull(documents.erasedAt),
        notInArray(documents.kind, [...KEPT_DOCUMENT_KINDS]),
        alsoTheirs.length
          ? or(inArray(documents.partyId, partyIds), inArray(documents.id, alsoTheirs))
          : inArray(documents.partyId, partyIds),
      ),
    );
}

/**
 * The kept staff emails that are theirs: stamped with their party when kept, or sent from an email
 * address of theirs, which covers mail kept before the sender was on record as anyone.
 */
async function keptEmailsOf(scope: BusinessScope, partyIds: string[]) {
  const { tx, businessId } = scope;
  const addresses = (
    await tx
      .select({ value: partyIdentifiers.value })
      .from(partyIdentifiers)
      .where(
        and(
          eq(partyIdentifiers.businessId, businessId),
          eq(partyIdentifiers.kind, 'email'),
          inArray(partyIdentifiers.partyId, partyIds),
        ),
      )
  ).map((row) => row.value);
  return tx
    .select({ id: emailLog.id, attachments: emailLog.attachments })
    .from(emailLog)
    .where(
      and(
        eq(emailLog.businessId, businessId),
        isNull(emailLog.redactedAt),
        addresses.length
          ? or(inArray(emailLog.partyId, partyIds), inArray(emailLog.fromAddress, addresses))
          : inArray(emailLog.partyId, partyIds),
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
    .select({ id: partyIdentifiers.id, value: partyIdentifiers.value })
    .from(partyIdentifiers)
    .where(and(eq(partyIdentifiers.businessId, businessId), inArray(partyIdentifiers.partyId, partyIds)));
  const identifierIds = ids(identifiers);
  const theirConversations = ids(
    await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.businessId, businessId), inArray(conversations.partyId, partyIds))),
  );
  const { theirs: jobRows, noted: notedJobs } = await jobsByOwner(scope, partyIds);
  const theirJobs = ids(jobRows);
  await count('jobs', theirJobs, (id) => redactJob(scope, id, how));
  await count('jobs', notedJobs, (id) => redactTenantDays(scope, id, how));

  // The titles of what they asked for: the objectives they requested, and those of their jobs.
  const asked = await tx
    .select({ id: objectives.id })
    .from(objectives)
    .where(and(eq(objectives.businessId, businessId), inArray(objectives.requestedByPartyId, partyIds)));
  await count('objectives', [...new Set([...ids(asked), ...jobRows.map((job) => job.objectiveId)])], (id) =>
    redactObjectiveTitle(scope, id, how),
  );
  const completions = theirJobs.length
    ? await tx
        .select({ id: jobCompletions.id })
        .from(jobCompletions)
        .where(and(eq(jobCompletions.businessId, businessId), inArray(jobCompletions.jobId, theirJobs)))
    : [];
  await count('job_completions', ids(completions), (id) => redactJobCompletion(scope, id, how));
  const versions = theirJobs.length
    ? await tx
        .select({ id: quoteVersions.id })
        .from(quoteVersions)
        .innerJoin(
          quotes,
          and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
        )
        .where(and(eq(quoteVersions.businessId, businessId), inArray(quotes.jobId, theirJobs)))
    : [];
  await count('quote_versions', ids(versions), (id) => redactQuoteWords(scope, id, how));
  const siteQuoteRows = theirJobs.length
    ? await tx
        .select({ id: schema.siteQuotes.id })
        .from(schema.siteQuotes)
        .where(and(eq(schema.siteQuotes.businessId, businessId), inArray(schema.siteQuotes.jobId, theirJobs)))
    : [];
  await count('site_quotes', ids(siteQuoteRows), (id) => redactSiteQuoteWords(scope, id, how));
  // Their jobs' posts in the handymen's Feed come down, with their title, lines and media.
  const posts = await tx
    .select({ id: feedPosts.id })
    .from(feedPosts)
    .where(
      and(
        eq(feedPosts.businessId, businessId),
        or(
          inArray(feedPosts.customerPartyId, partyIds),
          theirJobs.length ? inArray(feedPosts.jobId, theirJobs) : undefined,
        ),
      ),
    );
  await count('feed_posts', ids(posts), (id) => redactFeedPost(scope, id, how));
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

  // Messages from their numbers that never became turns. Read before the numbers are erased below.
  const unrecorded = identifiers.length
    ? await tx
        .select({ id: inboundReceipts.id })
        .from(inboundReceipts)
        .where(
          and(
            eq(inboundReceipts.businessId, businessId),
            isNull(inboundReceipts.redactedAt),
            inArray(
              inboundReceipts.sender,
              identifiers.map((row) => row.value),
            ),
          ),
        )
    : [];
  await count('inbound_receipts', ids(unrecorded), (id) => redactInboundReceipt(scope, id, how));

  // Mail kept from a staff address that they sent, linked to them or not.
  const keptEmails = await keptEmailsOf(scope, partyIds);
  await count('email_log', ids(keptEmails), (id) => redactEmailLog(scope, id, how));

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
  // The founder's reason on a growth draft whose figures count their jobs.
  const growthRationales = theirJobs.length
    ? await tx
        .select({ id: decisionRationales.id })
        .from(decisionRationales)
        .innerJoin(
          growthDrafts,
          and(
            eq(growthDrafts.businessId, decisionRationales.businessId),
            eq(growthDrafts.id, decisionRationales.growthDraftId),
          ),
        )
        .where(
          and(
            eq(decisionRationales.businessId, businessId),
            isNull(decisionRationales.redactedAt),
            sql`exists (
              select 1 from jsonb_array_elements(${growthDrafts.reason}->'figures') as figure,
                jsonb_array_elements_text(figure->'jobIds') as job
              where job in (${sql.join(
                theirJobs.map((job) => sql`${job}`),
                sql`, `,
              )})
            )`,
          ),
        )
    : [];
  await count('decision_rationales', [...ids(rationales), ...ids(growthRationales)], (id) =>
    redactDecisionRationale(scope, id, how),
  );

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
  // Notes on the person go; notes on a home go with its address, so a shared home keeps them.
  const droppedPropertyIds = ids(linkedProperties).filter((id) => !keptPropertyIds.has(id));
  const writtenDown = await tx
    .select({ id: notes.id })
    .from(notes)
    .where(
      and(
        eq(notes.businessId, businessId),
        or(
          inArray(notes.partyId, partyIds),
          droppedPropertyIds.length ? inArray(notes.propertyId, droppedPropertyIds) : undefined,
        ),
      ),
    );
  await count('notes', ids(writtenDown), (id) => redactNote(scope, id, how));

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

  // Their tenancies end and lose the name; an erased landlord's link stops opening, their notes
  // lose their words, and whoever rented from them no longer does.
  const theirLandlords = ids(
    await tx
      .select({ id: landlords.id })
      .from(landlords)
      .where(and(eq(landlords.businessId, businessId), inArray(landlords.partyId, partyIds))),
  );
  for (const landlordId of theirLandlords) {
    await revokeLandlordLink(scope, { landlordId, by: ask.by });
    await endPlansForErasure(scope, { landlordId, by: ask.by, now: ask.now });
  }
  const theirTenancies = await tx
    .select({ id: tenancies.id, tenantPartyId: tenancies.tenantPartyId })
    .from(tenancies)
    .where(
      and(
        eq(tenancies.businessId, businessId),
        or(
          inArray(tenancies.tenantPartyId, partyIds),
          theirLandlords.length ? inArray(tenancies.landlordId, theirLandlords) : undefined,
        ),
      ),
    );
  for (const tenancy of theirTenancies)
    await endTenancy(scope, { tenancyId: tenancy.id, by: ask.by, at: ask.now });
  await count(
    'tenancies',
    ids(theirTenancies.filter((tenancy) => partyIds.includes(tenancy.tenantPartyId))),
    (id) => redactTenancy(scope, id, how),
  );
  const landlordWords = theirLandlords.length
    ? await tx
        .select({ id: landlordNotes.id })
        .from(landlordNotes)
        .where(
          and(eq(landlordNotes.businessId, businessId), inArray(landlordNotes.landlordId, theirLandlords)),
        )
    : [];
  await count('landlord_notes', ids(landlordWords), (id) => redactLandlordNote(scope, id, how));

  // What an erased landlord typed about their homes goes: where things are, and what is in them.
  const filedPlaces = theirLandlords.length
    ? await tx
        .select({ id: homePlaces.id })
        .from(homePlaces)
        .where(and(eq(homePlaces.businessId, businessId), inArray(homePlaces.landlordId, theirLandlords)))
    : [];
  await count('home_places', ids(filedPlaces), (id) => redactHomePlace(scope, id, how));
  const filedItems = theirLandlords.length
    ? await tx
        .select({ id: homeItems.id })
        .from(homeItems)
        .where(and(eq(homeItems.businessId, businessId), inArray(homeItems.landlordId, theirLandlords)))
    : [];
  await count('home_items', ids(filedItems), (id) => redactHomeItem(scope, id, how));

  // An erased landlord's visits leave the diary and their reports stop opening. What was written on
  // a visit goes with the landlord, or with whoever rented the home when it was made.
  const reached = await visitsReached(scope, partyIds);
  for (const visit of reached.theirs) {
    if (visit.status === 'booked' && !visit.startedAt)
      await unbookHomeVisit(scope, { visitId: visit.id, by: ask.by }, ask.now);
    await revokeVisitReportLink(scope, { visitId: visit.id, by: ask.by });
  }
  // The tenant's upkeep score is an evaluation of them: it goes with them, whichever visit it was set on.
  for (const visitId of reached.ids) await clearVisitUpkeep(scope, { visitId, by: ask.by }, ask.now);
  const written = reached.ids.length
    ? await tx
        .select({ id: homeVisitChecks.id })
        .from(homeVisitChecks)
        .where(and(eq(homeVisitChecks.businessId, businessId), inArray(homeVisitChecks.visitId, reached.ids)))
    : [];
  await count('home_visit_checks', ids(written), (id) => redactHomeVisitCheck(scope, id, how));
  // What a tenant reported about a home goes with the tenant, or with the landlord whose home it is.
  const reported = await tx
    .select({ id: homeIssues.id })
    .from(homeIssues)
    .where(
      and(
        eq(homeIssues.businessId, businessId),
        or(
          inArray(homeIssues.tenantPartyId, partyIds),
          theirLandlords.length ? inArray(homeIssues.landlordId, theirLandlords) : undefined,
        ),
      ),
    );
  await count('home_issues', ids(reported), (id) => redactHomeIssue(scope, id, how));

  // A payer they named on a quote is a name they gave, held on a party of its own.
  const payers = jobRows.flatMap((job) => (job.payerPartyId ? [job.payerPartyId] : []));
  await count('party_identifiers', identifierIds, (id) => eraseIdentifier(scope, id, how));
  const tags = await tx
    .select({ id: spamTags.id })
    .from(spamTags)
    .where(and(eq(spamTags.businessId, businessId), inArray(spamTags.partyId, partyIds)));
  await count('spam_tags', ids(tags), (id) => redactSpamTag(scope, id, how));
  await count('parties', [...partyIds, ...payers], (id) => erasePartyName(scope, id, how));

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
