/**
 * A receipt the handyman already uploaded. The quote edit and the day receipt both name its
 * document. The bytes are in the object store; this only checks they are, and on the day puts the
 * receipt on Ben's queue with what the handyman says he paid.
 */
import {
  EXCEPTION_CONTEXT,
  exceptionKey,
  isUuid,
  partyActor,
  systemActor,
  type JobCategory,
  type JobReceiptRequest,
} from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { raiseReceiptToCheck, resolveException } from '@handy-os/desk';
import { lineMaterialsCost, receiptOverspendPence } from '@handy-os/domain';
import { loadQuoteForJob, quotedMaterialsOf } from '@handy-os/quoting';
import type { Principal } from '@handy-os/identity';
import { documentUploaded, type ObjectStore } from '@handy-os/orchestration';
import { and, eq, inArray, isNull } from 'drizzle-orm';

const { assignments, documents, exceptions } = schema;

export class ReceiptPhotoError extends Error {
  constructor() {
    super('That receipt photo cannot be filed.');
    this.name = 'ReceiptPhotoError';
  }
}

/** Ben has already checked this receipt: sending it again changes nothing. */
export class ReceiptCheckedError extends Error {
  constructor() {
    super('Ben has already checked this receipt.');
    this.name = 'ReceiptCheckedError';
  }
}

/** The document was named, and the store does not hold its bytes yet. */
export class ReceiptNotUploadedError extends Error {
  constructor() {
    super('That receipt photo has not been uploaded.');
    this.name = 'ReceiptNotUploadedError';
  }
}

function receiptDocumentIds(body: unknown): string[] {
  if (!body || typeof body !== 'object') return [];
  const lines = (body as { lines?: unknown }).lines;
  if (!Array.isArray(lines)) return [];
  const ids: string[] = [];
  for (const line of lines) {
    if (!line || typeof line !== 'object') continue;
    const materials = (line as { materials?: unknown }).materials;
    if (!Array.isArray(materials)) continue;
    for (const material of materials) {
      if (!material || typeof material !== 'object') continue;
      const id = (material as { receiptDocumentId?: unknown }).receiptDocumentId;
      if (typeof id === 'string') ids.push(id);
    }
  }
  return ids;
}

async function receiptsOnJob(
  scope: BusinessScope,
  jobId: string,
  ids: readonly string[],
): Promise<Map<string, { storageKey: string; contentHash: string | null; durability: string }>> {
  if (!ids.length) return new Map();
  const rows = await scope.tx
    .select({
      id: documents.id,
      storageKey: documents.storageKey,
      contentHash: documents.contentHash,
      durability: documents.durability,
      kind: documents.kind,
      jobId: documents.jobId,
    })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), inArray(documents.id, [...ids])));
  const found = new Map<string, { storageKey: string; contentHash: string | null; durability: string }>();
  for (const row of rows) {
    if ((row.kind !== 'receipt' && row.kind !== 'price_photo') || row.jobId !== jobId) continue;
    found.set(row.id, {
      storageKey: row.storageKey,
      contentHash: row.contentHash,
      durability: row.durability,
    });
  }
  return found;
}

/**
 * Every receipt a quote edit names is a receipt document on this job, and the store holds the
 * bytes. Does nothing when the edit names none.
 */
export async function requireReceiptObjects(
  db: Database,
  principal: Principal,
  jobId: string,
  body: unknown,
  store: ObjectStore,
): Promise<void> {
  const ids = receiptDocumentIds(body);
  if (!ids.length) return;
  const keys = await withBusiness(db, principal, (scope) => receiptsOnJob(scope, jobId, ids));
  for (const id of ids) {
    const document = keys.get(id);
    if (!document) throw new ReceiptPhotoError();
    if (!(await documentUploaded(store, document))) throw new ReceiptNotUploadedError();
  }
}

/** Receipts within what the quote allowed for materials are repaid by the system, with no person's check. */
const MATERIALS = systemActor('materials');

export interface DayReceiptOutcome {
  documentId: string;
  /** `repaid`: within what the quote allowed for materials. `overspend`: above it; Ben checks it. */
  outcome: 'repaid' | 'overspend';
  overspendPence: number;
  /** The line the overspend is asked of the customer for: its category and a title. Null when within the quote. */
  ask: { category: JobCategory; title: string; name: string } | null;
}

/**
 * File a receipt he added on the day, on a job he leads (the founder's decisions of 23 Nov 2026).
 * He buys the materials and is repaid at cost by his receipt. A receipt within what the quote allowed
 * for materials, for the line he names or else for the whole job, less what earlier receipts have
 * used, is repaid with no check: its card is raised and closed as checked in the same moment, so it
 * is in his pay. Anything above that is an overspend: the card stays open for Ben with the amount
 * over, and the caller asks the customer to approve the difference before the work continues. The
 * quote is not touched here. The same document twice updates the open check. Null when the job is not
 * his, or the document is not a receipt on it.
 */
export async function recordDayReceipt(
  db: Database,
  principal: Principal,
  jobId: string,
  receipt: JobReceiptRequest,
  store: ObjectStore,
): Promise<DayReceiptOutcome | null> {
  if (!isUuid(jobId) || !isUuid(receipt.documentId)) return null;
  return withBusiness(db, principal, async (scope) => {
    const [lead] = await scope.tx
      .select({ id: assignments.id })
      .from(assignments)
      .where(
        and(
          eq(assignments.businessId, scope.businessId),
          eq(assignments.jobId, jobId),
          eq(assignments.contractorPartyId, principal.partyId),
          eq(assignments.role, 'lead'),
          isNull(assignments.releasedAt),
        ),
      );
    if (!lead) return null;
    const keys = await receiptsOnJob(scope, jobId, [receipt.documentId]);
    const document = keys.get(receipt.documentId);
    if (!document) return null;
    if (!(await documentUploaded(store, document))) throw new ReceiptNotUploadedError();

    // What the quote that stands allowed for materials, at cost, on his line or on the whole job.
    // Only a quote that stands allows anything: against a draft every receipt is Ben's to check.
    const standing = (await loadQuoteForJob(scope, jobId))?.current;
    const version = standing?.status === 'approved' ? standing : null;
    const kept = version?.lines.filter((line) => line.status !== 'declined') ?? [];
    const line = receipt.lineKey ? kept.find((candidate) => candidate.lineKey === receipt.lineKey) : null;
    if (receipt.lineKey && !line) return null;
    const measured = line ? [line] : kept;
    const quotedCostPence = measured.reduce(
      (sum, each) =>
        sum + lineMaterialsCost(quotedMaterialsOf(each).map((m) => ({ ...m, ref: m.skuCode ?? m.name }))),
      0,
    );
    // What earlier receipts have already used of it: the day's other receipts for the same line (or
    // any line, for the whole job), and receipts already on the quote's own lines.
    const earlier = await scope.tx
      .select({ context: exceptions.context })
      .from(exceptions)
      .where(
        and(
          eq(exceptions.businessId, scope.businessId),
          eq(exceptions.jobId, jobId),
          eq(exceptions.kind, 'receipt_to_check'),
        ),
      );
    const onQuote = new Map<string, number>();
    for (const each of measured)
      for (const material of each.materials)
        if (material.receiptDocumentId)
          onQuote.set(
            material.receiptDocumentId,
            (onQuote.get(material.receiptDocumentId) ?? 0) + material.quantity * material.unitCostPence,
          );
    let alreadySpentPence = [...onQuote.values()].reduce((sum, cost) => sum + cost, 0);
    for (const row of earlier) {
      const context = EXCEPTION_CONTEXT.receipt_to_check.parse(row.context);
      if (context.documentId === receipt.documentId || !context.material) continue;
      if (line && context.lineKey !== line.lineKey) continue;
      // A receipt on the quote's lines is counted there; its day card adds only what is beyond that.
      const cost = context.material.quantity * context.material.receiptUnitPence;
      alreadySpentPence += Math.max(0, cost - (onQuote.get(context.documentId) ?? 0));
    }
    const overspendPence = receiptOverspendPence({
      quotedCostPence,
      alreadySpentPence,
      receiptPence: receipt.quantity * receipt.receiptUnitPence,
    });

    const by = partyActor(principal.partyId);
    const raised = await raiseReceiptToCheck(scope, {
      jobId,
      documentId: receipt.documentId,
      material: {
        name: receipt.name,
        quantity: receipt.quantity,
        receiptUnitPence: receipt.receiptUnitPence,
      },
      lineKey: line?.lineKey,
      overspendPence,
      by,
    });
    if (!raised) throw new ReceiptCheckedError();
    if (overspendPence === 0) {
      await resolveException(scope, {
        key: exceptionKey.receiptToCheck(receipt.documentId),
        resolution: 'checked',
        by: MATERIALS,
      });
      return { documentId: receipt.documentId, outcome: 'repaid', overspendPence: 0, ask: null };
    }
    return {
      documentId: receipt.documentId,
      outcome: 'overspend',
      overspendPence,
      ask: {
        category: line?.category ?? kept[0]?.category ?? 'other',
        title: `Materials above the quote: ${receipt.name}`.slice(0, 160),
        name: receipt.name,
      },
    };
  });
}
