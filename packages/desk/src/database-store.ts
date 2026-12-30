/**
 * The durable store: conversations kept in the database (`case_files`), one row each, behind the
 * business scope like every other row.
 *
 * It is not the in-process `CaseFileStore` (store.ts): a read here is a query, so every call takes
 * the transaction it runs in and answers a promise. The rules are the same ones. A job has one
 * open conversation at a time, which the table itself holds to (its unique index on the open row
 * of a job), and a conversation is changed in place by whoever holds it and then saved whole.
 *
 * A save names the revision it read. Where the row has moved on since, the save is refused
 * (`CaseFileConflictError`) and nothing is written: whoever lost reads the conversation again and
 * does its work on what is there now, so two passes over one conversation never overwrite each
 * other. Every write is a row change with its event, and the event says only that the record was
 * opened or changed: the words are in the row.
 *
 * A stored row is read through `upgradeCaseFile`, so a record written in an older shape is read in
 * the current one and no row is migrated.
 */
import {
  CustomerTimeframe,
  guaranteeLedBy,
  isUuid,
  PresentationDirectives,
  quotePagePresentationOf,
  standardQuotePresentation,
  type Actor,
  type QuotePagePresentation,
} from '@handy-os/contracts';
import { jobInvolves, appendEvent, DuplicateEventError, schema, type BusinessScope } from '@handy-os/db';
import { isWiderUrgency } from '@handy-os/domain';
import { repairLandlordStands } from '@handy-os/identity';
import { and, desc, eq, exists, inArray, or, sql } from 'drizzle-orm';
import { placementFor } from './tailoring';
import { isClosed, snapshot, upgradeCaseFile, type CaseFile, type Fact } from './case-file';
import { contextReadPayload, type CustomerContextBlock } from './customer-context';
import { EXTRAS_AFTER_PAYMENT_FOR, EXTRAS_FOR, GUARANTEE_FOR, pictureOf } from './customer-picture';
import { projectEnquiry } from './enquiry-projection';
import { raiseConversationHolds, resolveException } from './exceptions';
import { draftRetriesOf, draftSuperseded, modelRetriesOf, releaseOvertakenFailures } from './model-retry';
import { transitionJobStage } from './transition';

const { caseFiles, events, invoices, jobs, landlords, objectives } = schema;

/** A conversation as the store read it, with what a save needs to put it back. */
export interface StoredCaseFile {
  file: CaseFile;
  /** The revision it was read at. A save is refused once the row has moved past it. */
  revision: number;
  conversationId: string;
  /** The party it was opened for. */
  partyId: string;
  jobId: string | null;
}

/** The conversation changed in the database between the read and the save. Nothing was written. */
export class CaseFileConflictError extends Error {
  constructor(readonly caseFileId: string) {
    super(`conversation ${caseFileId} was changed by another pass since it was read`);
    this.name = 'CaseFileConflictError';
  }
}

type Row = typeof caseFiles.$inferSelect;

const stored = (row: Row): StoredCaseFile => ({
  file: upgradeCaseFile(row.record as unknown as CaseFile),
  revision: row.revision,
  conversationId: row.conversationId,
  partyId: row.partyId,
  jobId: row.jobId,
});

export async function loadCaseFile(scope: BusinessScope, id: string): Promise<StoredCaseFile | null> {
  if (!isUuid(id)) return null;
  const [row] = await scope.tx
    .select()
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.id, id)));
  return row ? stored(row) : null;
}

/** The open conversation (not booked or done) a person's next turn lands on, or null when they have none. */
export async function openCaseFileOf(scope: BusinessScope, partyId: string): Promise<StoredCaseFile | null> {
  const [row] = await scope.tx
    .select()
    .from(caseFiles)
    .where(
      and(
        eq(caseFiles.businessId, scope.businessId),
        eq(caseFiles.partyId, partyId),
        eq(caseFiles.isOpen, true),
      ),
    )
    .orderBy(desc(caseFiles.openedAt))
    .limit(1);
  return row ? stored(row) : null;
}

export async function openCaseFilesOf(
  scope: BusinessScope,
  partyId: string,
  includeBooked = false,
): Promise<StoredCaseFile[]> {
  const rows = await scope.tx
    .select()
    .from(caseFiles)
    .where(
      and(
        eq(caseFiles.businessId, scope.businessId),
        eq(caseFiles.partyId, partyId),
        includeBooked
          ? or(eq(caseFiles.isOpen, true), eq(caseFiles.stage, 'booked'))
          : eq(caseFiles.isOpen, true),
      ),
    )
    .orderBy(desc(caseFiles.openedAt));
  return rows.map(stored);
}

/**
 * The conversations of jobs finished since `since` (stage `done`): a thank-you, a reply to the
 * aftercare check, a referral or a guarantee question about a finished job is about that job, so the
 * case router may attach it there instead of opening a scoping enquiry beside it.
 */
export async function finishedCaseFilesOf(
  scope: BusinessScope,
  partyId: string,
  since: Date,
): Promise<StoredCaseFile[]> {
  const rows = await scope.tx
    .select()
    .from(caseFiles)
    .where(
      and(
        eq(caseFiles.businessId, scope.businessId),
        eq(caseFiles.partyId, partyId),
        eq(caseFiles.stage, 'done'),
        sql`exists (select 1 from events d where d.business_id = ${caseFiles.businessId}
          and d.job_id = ${caseFiles.jobId} and d.type = 'job.stage_changed'
          and d.payload->>'to' = 'done' and d.occurred_at > ${since})`,
      ),
    )
    .orderBy(desc(caseFiles.openedAt));
  return rows.map(stored);
}

/** The open and booked cases that are pieces of work: a landlord's account conversation is none. */
export async function openWorkFilesOf(scope: BusinessScope, partyId: string): Promise<StoredCaseFile[]> {
  return (await openCaseFilesOf(scope, partyId, true)).filter((held) => !held.file.landlordAccount);
}

export async function caseFileOfJob(scope: BusinessScope, jobId: string): Promise<StoredCaseFile | null> {
  const [row] = await scope.tx
    .select()
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.jobId, jobId)))
    .orderBy(desc(caseFiles.isOpen), desc(caseFiles.openedAt), desc(caseFiles.createdAt))
    .limit(1);
  return row ? stored(row) : null;
}

export interface NewCaseFile {
  /** The conversation as `open` made it. Its id is the row's, so it is a uuid. */
  file: CaseFile;
  conversationId: string;
  partyId: string;
  jobId: string | null;
  by: Actor;
}

/** Keep a conversation that has just been opened. Refused by the database when the job already has an open one. */
export async function createCaseFile(scope: BusinessScope, opened: NewCaseFile): Promise<StoredCaseFile> {
  const { file } = opened;
  if (!isUuid(file.id)) throw new TypeError('a stored conversation is a row: its id must be a uuid');
  // A landlord's account conversation is no piece of work to tailor.
  if (!file.tailoring && !file.landlordAccount) {
    const placed = await placementFor(scope, { partyId: opened.partyId, openedAt: new Date(file.openedAt) });
    if (placed) file.tailoring = placed;
  }
  await scope.tx.insert(caseFiles).values({
    id: file.id,
    businessId: scope.businessId,
    conversationId: opened.conversationId,
    partyId: opened.partyId,
    jobId: opened.jobId,
    stage: file.stage,
    isOpen: !isClosed(file.stage),
    record: snapshot(file) as unknown as Record<string, unknown>,
    openedAt: new Date(file.openedAt),
  });
  await appendEvent(scope, {
    type: 'casefile.opened',
    actor: opened.by,
    subjectId: file.id,
    payload: { conversationId: opened.conversationId, partyId: opened.partyId },
    idempotencyKey: `casefile.opened:${file.id}`,
    partyId: opened.partyId,
    ...(opened.jobId ? { jobId: opened.jobId } : {}),
  });
  return {
    file,
    revision: 1,
    conversationId: opened.conversationId,
    partyId: opened.partyId,
    jobId: opened.jobId,
  };
}

export function restoreQuotePresentations(file: CaseFile, stored: CaseFile, versionId?: string): void {
  const receipts =
    stored.context?.presentations?.filter(
      (r) => r.purpose === 'quote' && r.quoteVersionId && (!versionId || r.quoteVersionId === versionId),
    ) ?? [];
  if (!receipts.length) return;
  const block = (file.context ??= { signals: [], reading: null, marks: [] });
  const ids = new Set(receipts.map((r) => r.id));
  block.presentations = [
    ...(block.presentations ?? []).filter((r) => !ids.has(r.id)),
    ...structuredClone(receipts),
  ];
  const evidenceIds = new Set(receipts.flatMap((r) => r.directives.evidenceIds));
  const evidence = stored.context?.picture?.evidence.filter((e) => evidenceIds.has(e.id)) ?? [];
  if (evidence.length) {
    const picture = pictureOf(file);
    const kept = new Set(evidence.map((e) => e.id));
    picture.evidence = [...picture.evidence.filter((e) => !kept.has(e.id)), ...structuredClone(evidence)];
  }
}

export async function saveQuotePresentation(
  scope: BusinessScope,
  held: StoredCaseFile,
  source: CaseFile,
  receipt: NonNullable<CustomerContextBlock['presentations']>[number],
  by: Actor,
): Promise<void> {
  const [row] = await scope.tx
    .select()
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.id, held.file.id)))
    .for('update');
  if (!row || row.revision !== held.revision) throw new CaseFileConflictError(held.file.id);
  const file = stored(row).file;
  const block = (file.context ??= { signals: [], reading: null, marks: [] });
  const receipts = (block.presentations ??= []);
  const previous = receipts.findIndex((r) => r.id === receipt.id);
  if (previous >= 0 && receipts[previous]!.quoteVersionId) return;
  if (previous >= 0) receipts[previous] = structuredClone(receipt);
  else receipts.push(structuredClone(receipt));
  const evidenceIds = new Set(receipt.directives.evidenceIds);
  const evidence = source.context?.picture?.evidence.filter((e) => evidenceIds.has(e.id)) ?? [];
  if (evidence.length) {
    const picture = pictureOf(file);
    const existing = new Set(picture.evidence.map((e) => e.id));
    picture.evidence.push(...structuredClone(evidence.filter((e) => !existing.has(e.id))));
  }
  await scope.tx
    .update(caseFiles)
    .set({ record: snapshot(file) as unknown as Record<string, unknown> })
    .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.id, file.id)));
  await appendEvent(scope, {
    type: 'case.presentation_selected',
    actor: by,
    subjectId: file.id,
    payload: {
      pictureVersion: receipt.pictureVersion,
      receiptId: receipt.id,
      purpose: receipt.purpose,
      ...(receipt.tailoring ? { tailoring: receipt.tailoring, saidCue: receipt.saidCue ?? false } : {}),
    },
    idempotencyKey: `case.presentation_selected:${file.id}:${receipt.id}:${receipt.pictureVersion}:quote:${receipt.quoteVersionId}`,
    partyId: held.partyId,
    ...(held.jobId ? { jobId: held.jobId } : {}),
  });
}

/**
 * How the customer's page sets a quote version out: the page's part of the directives kept for it
 * when it was drafted (`saveQuotePresentation`), as they were then. The picture is not read, so
 * what was learned since changes nothing here. `versionIds` is the version, then the versions it was
 * made from, nearest first: an edit or a reissue has no directives of its own and keeps its source's.
 * Standard where none were kept. On a tenant's repair that the home's landlord or property manager
 * is to pay for, the Handy Guarantee and the extras' order are the ones for them, whatever was kept, with the promise a
 * kept worry asks about (done properly, turning up) still led first. Only
 * `quotePagePresentationOf`'s fields leave: no evidence id, no picture fact, none of the customer's
 * words.
 */
export async function quotePagePresentation(
  scope: BusinessScope,
  input: { jobId: string; versionIds: readonly string[] },
): Promise<QuotePagePresentation> {
  const rows = await scope.tx
    .select({ receipts: sql<unknown>`${caseFiles.record}->'context'->'presentations'` })
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.jobId, input.jobId)))
    .orderBy(desc(caseFiles.openedAt), desc(caseFiles.createdAt));
  const kept = new Map<string, PresentationDirectives>();
  for (const { receipts } of rows)
    for (const receipt of Array.isArray(receipts) ? (receipts as unknown[]) : []) {
      const { purpose, quoteVersionId, directives } = (receipt ?? {}) as Record<string, unknown>;
      if (purpose !== 'quote' || typeof quoteVersionId !== 'string' || kept.has(quoteVersionId)) continue;
      // A field this release does not know is dropped; a value it does not know makes it no
      // receipt, and the page is standard.
      const read = PresentationDirectives.safeParse(directives);
      if (read.success) kept.set(quoteVersionId, read.data);
    }
  const versionId = input.versionIds.find((id) => kept.has(id));
  const shown = versionId ? quotePagePresentationOf(kept.get(versionId)!) : standardQuotePresentation();
  const payer = await tenantRepairPayer(scope, input.jobId);
  if (!payer) return shown;
  // The receipt was set out from the tenant's case, where "my flat" reads as the reader's own home.
  const { fears, guaranteeOrder } = GUARANTEE_FOR[payer];
  return {
    ...shown,
    fears,
    guaranteeOrder: guaranteeLedBy(guaranteeOrder, shown.concernAnswers),
    extrasOrder: [...EXTRAS_FOR[payer]],
    extrasAfterPayment: [...EXTRAS_AFTER_PAYMENT_FOR[payer]],
  };
}

/** Whose property a tenant's repair is to the one paying for it; null for every other job. */
async function tenantRepairPayer(
  scope: BusinessScope,
  jobId: string,
): Promise<'landlord' | 'managing_agent' | null> {
  const [job] = await scope.tx
    .select({ tenantPartyId: jobs.tenantPartyId, kind: landlords.kind })
    .from(jobs)
    .leftJoin(
      landlords,
      and(eq(landlords.businessId, jobs.businessId), eq(landlords.partyId, jobs.customerPartyId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job?.tenantPartyId || !(await repairLandlordStands(scope, jobId))) return null;
  return job.kind === 'manager' ? 'managing_agent' : 'landlord';
}

/**
 * Put a conversation back as it now stands. `runId` is the desk run that changed it, when one did.
 * Throws `CaseFileConflictError`, having written nothing, when the row has moved past the revision
 * that was read.
 */
export async function saveCaseFile(
  scope: BusinessScope,
  held: StoredCaseFile,
  about: { by: Actor; runId?: string; now?: Date },
): Promise<StoredCaseFile> {
  const { file } = held;
  // The job first, in the order every contact path takes (the job, then the customer). The events
  // below share-lock the customer, so a save that reached the job only after them could wait on a
  // contact path that holds the job and waits on the customer: a deadlock.
  if (held.jobId)
    await scope.tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, held.jobId)))
      .for('no key update');
  const [current] = await scope.tx
    .select()
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.id, file.id)))
    .for('update');
  if (!current || current.revision !== held.revision) throw new CaseFileConflictError(file.id);
  restoreQuotePresentations(file, stored(current).file);
  // The tenant of a repair is known only once the job names them, so the mark is made here, on any save.
  if (file.tailoring && !file.tailoring.excluded && held.jobId) {
    const [job] = await scope.tx
      .select({ tenantPartyId: jobs.tenantPartyId })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, held.jobId)));
    if (job?.tenantPartyId && job.tenantPartyId === held.partyId)
      file.tailoring = { ...file.tailoring, excluded: true };
  }
  releaseOvertakenFailures(file, about.now ?? new Date());
  const revision = held.revision + 1;
  const open = !isClosed(file.stage);
  const written = await scope.tx
    .update(caseFiles)
    .set({
      record: snapshot(file) as unknown as Record<string, unknown>,
      stage: file.stage,
      isOpen: open,
      revision,
      updatedAt: about.now ?? new Date(),
    })
    .where(
      and(
        eq(caseFiles.businessId, scope.businessId),
        eq(caseFiles.id, file.id),
        eq(caseFiles.revision, held.revision),
      ),
    )
    .returning({ id: caseFiles.id });
  if (!written.length) throw new CaseFileConflictError(file.id);
  await appendEvent(scope, {
    type: 'casefile.recorded',
    actor: about.by,
    subjectId: file.id,
    payload: { revision, stage: file.stage, open },
    idempotencyKey: `casefile.recorded:${file.id}:${revision}`,
    partyId: held.partyId,
    ...(held.jobId ? { jobId: held.jobId } : {}),
    ...(about.runId ? { runId: about.runId } : {}),
  });
  // A changed customer context reading is recorded once, under its number, by the save that carries it.
  const reading = file.context?.reading;
  if (reading)
    await appendEvent(scope, {
      type: 'case.context_read',
      actor: about.by,
      subjectId: file.id,
      payload: contextReadPayload(reading),
      idempotencyKey: `case.context_read:${file.id}:${reading.n}`,
      partyId: held.partyId,
      ...(held.jobId ? { jobId: held.jobId } : {}),
      ...(about.runId ? { runId: about.runId } : {}),
    }).catch((error: unknown) => {
      if (!(error instanceof DuplicateEventError)) throw error;
    });
  if (file.context?.picture) {
    await appendEvent(scope, {
      type: 'case.picture_updated',
      actor: about.by,
      subjectId: file.id,
      payload: { schemaVersion: 1, pictureVersion: file.context.picture.version },
      idempotencyKey: `case.picture_updated:${file.id}:${file.context.picture.version}`,
      partyId: held.partyId,
      ...(held.jobId ? { jobId: held.jobId } : {}),
      ...(about.runId ? { runId: about.runId } : {}),
    }).catch((error: unknown) => {
      if (!(error instanceof DuplicateEventError)) throw error;
    });
  }
  for (const receipt of file.context?.presentations ?? []) {
    await appendEvent(scope, {
      type: 'case.presentation_selected',
      actor: about.by,
      subjectId: file.id,
      payload: {
        pictureVersion: receipt.pictureVersion,
        receiptId: receipt.id,
        purpose: receipt.purpose,
        ...(receipt.tailoring ? { tailoring: receipt.tailoring, saidCue: receipt.saidCue ?? false } : {}),
      },
      idempotencyKey: `case.presentation_selected:${file.id}:${receipt.id}:${receipt.pictureVersion}`,
      partyId: held.partyId,
      ...(held.jobId ? { jobId: held.jobId } : {}),
      ...(about.runId ? { runId: about.runId } : {}),
    }).catch((error: unknown) => {
      if (!(error instanceof DuplicateEventError)) throw error;
    });
  }
  if (held.jobId) await projectEnquiry(scope, { jobId: held.jobId, file, by: about.by });
  const fact = file.facts.findLast((f) => f.key === 'customer_timeframe');
  if (held.jobId && fact) await recordJobCustomerTimeframe(scope, { jobId: held.jobId, fact, by: about.by });
  await raiseConversationHolds(scope, {
    jobId: held.jobId,
    conversationId: held.conversationId,
    caseFileId: file.id,
    held: file.held,
    modelFailureTurnIds: (file.runs ?? [])
      .filter((run) => run.failures?.length)
      .flatMap((run) => (run.turnId ? [run.turnId] : [])),
    modelRetries: modelRetriesOf(file),
    draftRetries: draftRetriesOf(file),
    draftSuperseded: (turnId) => draftSuperseded(file, turnId),
    released: file.releases,
    by: about.by,
    at: about.now,
  });
  for (const release of file.releases) {
    if (!release.reason.startsWith('customer_media_review:')) continue;
    for (const prefix of ['customer_media_review', 'customer_media_review_overdue'])
      await resolveException(scope, {
        key: `held:${prefix}:${release.itemId}`,
        resolution: 'cleared',
        by: about.by,
        at: about.now,
      });
  }
  return { ...held, revision };
}

async function timeframeSourceOrder(
  scope: BusinessScope,
  jobId: string,
  turnId: string | null,
  fallback: string | null,
): Promise<string | null> {
  if (turnId && isUuid(turnId)) {
    const [turn] = await scope.tx
      .select({ at: schema.turns.occurredAt, createdAt: schema.turns.createdAt })
      .from(schema.turns)
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId)));
    if (turn) return `${turn.at.toISOString()}/${turn.createdAt.toISOString()}`;
  }
  const held = turnId ? await caseFileOfJob(scope, jobId) : null;
  return held?.file.turns.find((turn) => turn.id === turnId)?.at ?? fallback;
}

/** The one timeframe writer, shared by the durable save and the pre-pricing handoff. */
export async function recordJobCustomerTimeframe(
  scope: BusinessScope,
  input: { jobId: string; fact: Fact; by: Actor },
): Promise<void> {
  if (input.fact.key !== 'customer_timeframe') return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.fact.value);
  } catch {
    parsed = null;
  }
  const timeframe = CustomerTimeframe.safeParse(parsed);
  if (timeframe.success) {
    const mine = and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId));
    // Not FOR UPDATE: that also refuses the share lock an event naming the job takes on it, and
    // a send settling on the job would close a deadlock.
    const [job] = await scope.tx
      .select({ customerTimeframe: jobs.customerTimeframe, jobScope: jobs.scope })
      .from(jobs)
      .where(mine)
      .for('no key update');
    const idempotencyKey = `job.customer_timeframe_recorded:${input.jobId}:${input.fact.id}`;
    const [recorded] = await scope.tx
      .select({ id: events.id })
      .from(events)
      .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, idempotencyKey)));
    if (!job || recorded) return;
    const sourceOrder = (await timeframeSourceOrder(
      scope,
      input.jobId,
      input.fact.source.kind === 'thread' ? input.fact.source.turnId : null,
      input.fact.at,
    ))!;
    const jobScope = job.jobScope as Record<string, unknown>;
    const previous = jobScope.customerTimeframeOrder as
      { sourceOrder: string; factAt: string | null } | undefined;
    if (
      previous &&
      (sourceOrder < previous.sourceOrder ||
        (sourceOrder === previous.sourceOrder && previous.factAt !== null && input.fact.at < previous.factAt))
    )
      return;
    await scope.tx
      .update(jobs)
      .set({
        customerTimeframe: timeframe.data,
        scope: { ...jobScope, customerTimeframeOrder: { sourceOrder, factAt: input.fact.at } },
      })
      .where(mine);
    await appendEvent(scope, {
      type: 'job.customer_timeframe_recorded',
      actor: input.by,
      subjectId: input.jobId,
      payload: {},
      idempotencyKey,
      jobId: input.jobId,
    });
  }
}

/** The timeframe a job carries when the case router read it as urgent and nothing else said when it is wanted. */
export const URGENT_TIMEFRAME_LABEL = 'Wanted urgently';

export async function markJobUrgent(
  scope: BusinessScope,
  input: { jobId: string; turnId: string; by: Actor },
): Promise<void> {
  const mine = and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId));
  // Not FOR UPDATE: that also refuses the share lock an event naming the job takes on it, and
  // a send settling on the job would close a deadlock.
  const [job] = await scope.tx
    .select({ customerTimeframe: jobs.customerTimeframe, jobScope: jobs.scope })
    .from(jobs)
    .where(mine)
    .for('no key update');
  if (!job) return;
  const sourceOrder = await timeframeSourceOrder(scope, input.jobId, input.turnId, null);
  if (!sourceOrder) return;
  const jobScope = job.jobScope as Record<string, unknown>;
  const previous = jobScope.customerTimeframeOrder as
    { sourceOrder: string; factAt: string | null } | undefined;
  if (previous && sourceOrder <= previous.sourceOrder) return;
  const idempotencyKey = `job.customer_timeframe_recorded:${input.jobId}:router:${input.turnId}`;
  const [recorded] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, idempotencyKey)));
  if (recorded) return;
  await scope.tx
    .update(jobs)
    .set({
      customerTimeframe: {
        urgency: 'urgent',
        byDate: null,
        label: job.customerTimeframe?.label ?? URGENT_TIMEFRAME_LABEL,
      },
      scope: {
        ...jobScope,
        customerTimeframeOrder: { sourceOrder, factAt: null },
        ...(job.customerTimeframe && job.customerTimeframe.urgency !== 'urgent'
          ? { originalCustomerTimeframe: job.customerTimeframe }
          : {}),
      },
    })
    .where(mine);
  await appendEvent(scope, {
    type: 'job.customer_timeframe_recorded',
    actor: input.by,
    subjectId: input.jobId,
    payload: {},
    idempotencyKey,
    jobId: input.jobId,
  });
}

/** The words a widened window carries: the customer chose it on the quote page, so nothing of theirs is copied. */
export const WIDENED_TIMEFRAME_LABEL: Record<'this_week' | 'next_two_weeks' | 'flexible', string> = {
  this_week: 'This week is fine',
  next_two_weeks: 'Within two weeks is fine',
  flexible: 'Any time is fine',
};

/**
 * The customer widens the window the desk inferred (the founder's decision of 18 Nov 2026): on the
 * quote page, to the window it offers (`widenTarget`, @handy-os/domain). Only ever wider: a request
 * for a window no further out than the current one changes nothing, so a repeated tap is safe.
 * It is the newest statement of when the job is wanted, so an older fact read later does not undo it,
 * and the window the desk inferred is kept beside it (`originalCustomerTimeframe`).
 */
export async function widenJobCustomerTimeframe(
  scope: BusinessScope,
  input: { jobId: string; to: 'this_week' | 'next_two_weeks' | 'flexible'; by: Actor; at: Date },
): Promise<{ widened: boolean }> {
  const mine = and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId));
  const [job] = await scope.tx
    .select({ customerTimeframe: jobs.customerTimeframe, jobScope: jobs.scope })
    .from(jobs)
    .where(mine)
    .for('update');
  const current = job?.customerTimeframe;
  if (!job || !current?.urgency || !isWiderUrgency(current.urgency, input.to)) return { widened: false };
  const jobScope = job.jobScope as Record<string, unknown>;
  const at = input.at.toISOString();
  await scope.tx
    .update(jobs)
    .set({
      customerTimeframe: { urgency: input.to, byDate: null, label: WIDENED_TIMEFRAME_LABEL[input.to] },
      scope: {
        ...jobScope,
        customerTimeframeOrder: { sourceOrder: `${at}/${at}`, factAt: at },
        originalCustomerTimeframe: jobScope.originalCustomerTimeframe ?? current,
      },
    })
    .where(mine);
  await appendEvent(scope, {
    type: 'job.customer_timeframe_recorded',
    actor: input.by,
    subjectId: input.jobId,
    payload: {},
    idempotencyKey: `job.customer_timeframe_recorded:${input.jobId}:widened:${input.to}`,
    occurredAt: input.at,
    jobId: input.jobId,
  });
  return { widened: true };
}

// ---------------------------------------------------------------- the job a conversation is about

/** The title of a job nobody has described yet. It names nothing, so no message to a customer says it. */
export const UNTITLED_ENQUIRY = 'New enquiry';

/**
 * Open the job an enquiry is about: an objective of one job, at `enquiry`, for the person who
 * wrote in. A conversation is one per job, so this is called once, when the conversation is opened.
 * The title is a placeholder until the job is described; what the job is lives on the conversation.
 */
export async function openEnquiryJob(
  scope: BusinessScope,
  enquiry: { customerPartyId: string; by: Actor; repeatJobId?: string },
): Promise<{ jobId: string; objectiveId: string }> {
  // A reference is only a hint. The channel identity must own the completed job in this business.
  const [previous] =
    enquiry.repeatJobId && isUuid(enquiry.repeatJobId)
      ? await scope.tx
          .select({ id: jobs.id, propertyId: jobs.propertyId })
          .from(jobs)
          .where(
            and(
              eq(jobs.businessId, scope.businessId),
              eq(jobs.id, enquiry.repeatJobId),
              eq(jobs.customerPartyId, enquiry.customerPartyId),
              inArray(jobs.stage, ['done', 'closed']),
            ),
          )
      : [];
  const [objective] = await scope.tx
    .insert(objectives)
    .values({
      businessId: scope.businessId,
      title: UNTITLED_ENQUIRY,
      propertyId: previous?.propertyId ?? null,
      requestedByPartyId: enquiry.customerPartyId,
    })
    .returning({ id: objectives.id });
  const objectiveId = objective!.id;
  await appendEvent(scope, {
    type: 'objective.created',
    actor: enquiry.by,
    subjectId: objectiveId,
    payload: {},
    idempotencyKey: `objective.created:${objectiveId}`,
    partyId: enquiry.customerPartyId,
  });
  const [job] = await scope.tx
    .insert(jobs)
    .values({
      businessId: scope.businessId,
      objectiveId,
      customerPartyId: enquiry.customerPartyId,
      propertyId: previous?.propertyId ?? null,
      scope: previous ? { repeatJobId: previous.id } : {},
    })
    .returning({ id: jobs.id });
  const jobId = job!.id;
  await appendEvent(scope, {
    type: 'job.created',
    actor: enquiry.by,
    subjectId: jobId,
    payload: { objectiveId, stage: 'enquiry' },
    idempotencyKey: `job.created:${jobId}`,
    jobId,
    partyId: enquiry.customerPartyId,
  });
  return { jobId, objectiveId };
}

/**
 * Keep the job's stage in step with its conversation, for the one move the Scoping lane owns: an
 * enquiry whose conversation has got past first contact is being scoped. Every later stage is moved
 * by the lane that owns it (a quote sent, a date booked), never from here.
 */
export async function noteScopingBegun(
  scope: BusinessScope,
  held: StoredCaseFile,
  by: Actor,
): Promise<{ moved: boolean }> {
  if (!held.jobId || held.file.stage === 'first_contact') return { moved: false };
  const mine = and(eq(jobs.businessId, scope.businessId), eq(jobs.id, held.jobId));
  // Not FOR UPDATE: that also refuses the share lock an event naming the job takes on it, and
  // a send settling on the job would close a deadlock.
  const [job] = await scope.tx.select({ stage: jobs.stage }).from(jobs).where(mine).for('no key update');
  if (job?.stage !== 'enquiry') return { moved: false };
  const { moved } = await transitionJobStage(scope, {
    jobId: held.jobId,
    to: 'scoping',
    by,
    evidence: `conversation:${held.conversationId}`,
  });
  return { moved };
}

/** The stages a job reaches only once it has been quoted. */
const QUOTED_STAGES = ['quoted', 'accepted', 'scheduled', 'in_progress', 'verifying', 'done'] as const;

/**
 * Whether the person is a customer of a job that has been quoted (it is at a stage past scoping, or
 * its event record holds a move to one) or that has an invoice on record (a payment is always against
 * an invoice). This is what makes them known rather than new. A job quoted and then cancelled or
 * closed still counts. A job still at enquiry or scoping, or one cancelled or closed without a quote
 * or an invoice, does not: every first message opens one, a wrong number's included.
 */
export async function hasQuotedOrInvoicedJob(scope: BusinessScope, partyId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        jobInvolves(partyId),
        or(
          inArray(jobs.stage, QUOTED_STAGES),
          exists(
            scope.tx
              .select({ id: events.id })
              .from(events)
              .where(
                and(
                  eq(events.businessId, jobs.businessId),
                  eq(events.subjectTable, 'jobs'),
                  eq(events.subjectId, jobs.id),
                  eq(events.type, 'job.stage_changed'),
                  inArray(sql`${events.payload}->>'to'`, QUOTED_STAGES),
                ),
              ),
          ),
          exists(
            scope.tx
              .select({ id: invoices.id })
              .from(invoices)
              .where(and(eq(invoices.businessId, jobs.businessId), eq(invoices.jobId, jobs.id))),
          ),
        ),
      ),
    )
    .limit(1);
  return !!job;
}
