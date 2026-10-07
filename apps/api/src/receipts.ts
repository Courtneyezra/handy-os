/**
 * A receipt the handyman already uploaded. The quote edit and the day receipt both name its
 * document. The bytes are in the object store; this only checks they are, and on the day puts the
 * receipt on Ben's queue with what the handyman says he paid.
 */
import { createHash } from 'node:crypto';
import { isUuid, partyActor, type JobReceiptRequest } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { raiseReceiptToCheck } from '@handy-os/desk';
import type { Principal } from '@handy-os/identity';
import type { ObjectStore } from '@handy-os/orchestration';
import { and, eq, inArray, isNull } from 'drizzle-orm';

const { assignments, documents } = schema;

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
): Promise<Map<string, { storageKey: string; contentHash: string | null }>> {
  if (!ids.length) return new Map();
  const rows = await scope.tx
    .select({
      id: documents.id,
      storageKey: documents.storageKey,
      contentHash: documents.contentHash,
      kind: documents.kind,
      jobId: documents.jobId,
    })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), inArray(documents.id, [...ids])));
  const found = new Map<string, { storageKey: string; contentHash: string | null }>();
  for (const row of rows) {
    if (row.kind !== 'receipt' || row.jobId !== jobId) continue;
    found.set(row.id, { storageKey: row.storageKey, contentHash: row.contentHash });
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
    const object = await store.get(document.storageKey);
    if (!object || createHash('sha256').update(object.bytes).digest('hex') !== document.contentHash)
      throw new ReceiptNotUploadedError();
  }
}

/**
 * File a receipt he added on the day, on a job he leads, and put it on Ben's queue with what he
 * says he paid. The quote is not touched and nothing is added to his pay: Ben decides. The same
 * document twice updates the open check. Null when the job is not his, or the document is not a
 * receipt on it.
 */
export async function recordDayReceipt(
  db: Database,
  principal: Principal,
  jobId: string,
  receipt: JobReceiptRequest,
  store: ObjectStore,
): Promise<string | null> {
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
    const object = await store.get(document.storageKey);
    if (!object || createHash('sha256').update(object.bytes).digest('hex') !== document.contentHash)
      throw new ReceiptNotUploadedError();
    const raised = await raiseReceiptToCheck(scope, {
      jobId,
      documentId: receipt.documentId,
      material: {
        name: receipt.name,
        quantity: receipt.quantity,
        receiptUnitPence: receipt.receiptUnitPence,
      },
      by: partyActor(principal.partyId),
    });
    if (!raised) throw new ReceiptCheckedError();
    return receipt.documentId;
  });
}
