/**
 * File a receipt photo onto the job before a quote edit is priced.
 *
 * The screen sends the photo's hash, not the file. The row says the file is not in the durable
 * store yet. The same photo filed twice is the same row. A later refusal of the edit leaves the
 * row: filing it again finds it.
 */
import { randomUUID } from 'node:crypto';
import { isUuid, partyActor, type JobReceiptRequest } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { raiseReceiptToCheck } from '@handy-os/desk';
import type { Principal } from '@handy-os/identity';
import { and, eq, isNull } from 'drizzle-orm';

const { assignments, documents } = schema;

const SHA256 = /^[a-f0-9]{64}$/;
const IMAGE = /^image\/[a-z0-9.+-]+$/;
/** A phone photo, not an archive. The bytes themselves are not stored. */
const MAX_BYTES = 15_000_000;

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

interface Photo {
  sha256: string;
  contentType: string;
  byteLength: number;
}

function readPhoto(value: unknown): Photo {
  if (!value || typeof value !== 'object') throw new ReceiptPhotoError();
  const photo = value as Record<string, unknown>;
  const sha256 = typeof photo.sha256 === 'string' ? photo.sha256.toLowerCase() : '';
  const contentType = typeof photo.contentType === 'string' ? photo.contentType.toLowerCase() : '';
  const { byteLength } = photo;
  if (
    !SHA256.test(sha256) ||
    !IMAGE.test(contentType) ||
    typeof byteLength !== 'number' ||
    !Number.isInteger(byteLength) ||
    byteLength < 1 ||
    byteLength > MAX_BYTES
  ) {
    throw new ReceiptPhotoError();
  }
  return { sha256, contentType, byteLength };
}

async function fileReceipt(
  scope: BusinessScope,
  jobId: string,
  partyId: string,
  photo: Photo,
): Promise<string> {
  const storageKey = `receipt/${photo.sha256}`;
  const [existing] = await scope.tx
    .select({ id: documents.id, kind: documents.kind, jobId: documents.jobId })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.storageKey, storageKey)));
  if (existing) {
    if (existing.kind === 'receipt' && existing.jobId === jobId) return existing.id;
    throw new ReceiptPhotoError();
  }
  const id = randomUUID();
  await scope.tx.insert(documents).values({
    id,
    businessId: scope.businessId,
    kind: 'receipt',
    storageKey,
    durability: 'local_only',
    contentHash: photo.sha256,
    retentionClass: 'job_record',
    jobId,
    partyId,
  });
  await appendEvent(scope, {
    type: 'document.recorded',
    actor: partyActor(partyId),
    subjectId: id,
    payload: { kind: 'receipt' },
    idempotencyKey: `document.recorded:${id}`,
    jobId,
  });
  return id;
}

/**
 * File a receipt he added on the day, on a job he leads, and put it on Ben's queue with what he
 * says he paid. The quote is not touched and nothing is added to his pay: Ben decides. The same
 * photo twice is the same row. Null when the job is not his.
 */
export async function recordDayReceipt(
  db: Database,
  principal: Principal,
  jobId: string,
  receipt: JobReceiptRequest,
): Promise<string | null> {
  if (!isUuid(jobId)) return null;
  const photo = readPhoto(receipt);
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
    const documentId = await fileReceipt(scope, jobId, principal.partyId, photo);
    const raised = await raiseReceiptToCheck(scope, {
      jobId,
      documentId,
      material: {
        name: receipt.name,
        quantity: receipt.quantity,
        receiptUnitPence: receipt.receiptUnitPence,
      },
      by: partyActor(principal.partyId),
    });
    if (!raised) throw new ReceiptCheckedError();
    return documentId;
  });
}

/**
 * Rewrite each `photo` on a receipt material into the document's id. Does nothing when the body
 * carries no photo. Validates every photo before it files the first, so a bad one files none.
 */
export async function attachReceipts(
  db: Database,
  principal: Principal,
  jobId: string,
  body: unknown,
): Promise<void> {
  if (!body || typeof body !== 'object') return;
  const lines = (body as { lines?: unknown }).lines;
  if (!Array.isArray(lines)) return;
  const pending: Array<{ material: Record<string, unknown>; photo: Photo }> = [];
  for (const line of lines) {
    if (!line || typeof line !== 'object') continue;
    const materials = (line as { materials?: unknown }).materials;
    if (!Array.isArray(materials)) continue;
    for (const material of materials) {
      if (!material || typeof material !== 'object' || !('photo' in material)) continue;
      const row = material as Record<string, unknown>;
      pending.push({ material: row, photo: readPhoto(row.photo) });
    }
  }
  if (!pending.length) return;
  await withBusiness(db, principal, async (scope) => {
    for (const item of pending) {
      item.material.receiptDocumentId = await fileReceipt(scope, jobId, principal.partyId, item.photo);
      delete item.material.photo;
    }
  });
}
