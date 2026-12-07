/**
 * The papers kept for a let home (gas safety, electrical and energy certificates), each with the date
 * it runs out. A file is filed as a job photo is: ask for a signed upload URL bound to the declared
 * type, size and sha256, PUT the bytes there, then add the paper. A paper is a `certificate`
 * document, a kept record.
 */
import { randomUUID } from 'node:crypto';
import {
  HOME_PAPER_MAX_BYTES,
  HOME_PAPER_TYPES,
  type Actor,
  type AddPaperRequest,
  type PreparePaperRequest,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { homesOf, landlordById, LandlordNotFoundError, LandlordRefusedError } from '@handy-os/identity';
import type { ObjectStore, SignedUpload } from '@handy-os/money';
import { and, desc, eq } from 'drizzle-orm';
import { documentUploaded } from './storage';

const { documents, homePapers } = schema;

/** The landlord, once the home is one of theirs; otherwise nothing is found. */
export async function requireHome(scope: BusinessScope, landlordId: string, propertyId: string) {
  const landlord = await landlordById(scope, landlordId);
  if (!landlord) throw new LandlordNotFoundError();
  if (!(await homesOf(scope, landlord.partyId)).some((home) => home.propertyId === propertyId))
    throw new LandlordNotFoundError();
  return landlord;
}

/** What one kind of file kept for a home is: its document kind, key segment, allowed types and size. */
export interface HomeUpload {
  kind: 'certificate' | 'home_item_photo';
  segment: string;
  types: readonly string[];
  maxBytes: number;
}

const keyOf = (upload: HomeUpload, businessId: string, propertyId: string, sha256: string) =>
  `${businessId}/home/${propertyId}/${upload.segment}/${sha256}`;

/** A signed upload for a file of this home, bound to the file that was named. One record per file. */
export async function prepareHomeUpload(
  scope: BusinessScope,
  upload: HomeUpload,
  landlord: { partyId: string },
  input: { propertyId: string; contentType: string; byteLength: number; sha256: string; by: Actor },
  store: ObjectStore,
): Promise<SignedUpload & { documentId: string }> {
  const storageKey = keyOf(upload, scope.businessId, input.propertyId, input.sha256);
  const [held] = await scope.tx
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.storageKey, storageKey)));
  const documentId = held?.id ?? randomUUID();
  if (!held) {
    await scope.tx.insert(documents).values({
      id: documentId,
      businessId: scope.businessId,
      kind: upload.kind,
      storageKey,
      durability: 'local_only',
      contentHash: input.sha256,
      retentionClass: 'job_record',
      partyId: landlord.partyId,
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: input.by,
      subjectId: documentId,
      payload: { kind: upload.kind },
      idempotencyKey: `document.recorded:${storageKey}`,
      partyId: landlord.partyId,
    });
  }
  const signed = await store.signUpload({
    storageKey,
    contentType: input.contentType,
    byteLength: input.byteLength,
    sha256: input.sha256,
  });
  return { documentId, ...signed };
}

/** The bytes are in the store and are the file that was named: its document, or a refusal. */
export async function checkedHomeUpload(
  scope: BusinessScope,
  upload: HomeUpload,
  input: { propertyId: string; documentId: string; by: Actor },
  store: ObjectStore,
) {
  const [document] = await scope.tx
    .select()
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, input.documentId)));
  if (
    !document ||
    document.kind !== upload.kind ||
    !document.storageKey.startsWith(keyOf(upload, scope.businessId, input.propertyId, ''))
  )
    throw new LandlordNotFoundError();
  const head = await store.head(document.storageKey);
  if (
    !head ||
    !upload.types.includes(head.contentType) ||
    head.byteLength > upload.maxBytes ||
    !(await documentUploaded({ durability: 'local_only', get: store.get.bind(store) }, document))
  )
    throw new LandlordRefusedError('paper_not_uploaded');
  if (store.durability === 'stored' && document.durability !== 'stored') {
    await scope.tx
      .update(documents)
      .set({ durability: 'stored' })
      .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, document.id)));
    await appendEvent(scope, {
      type: 'document.stored',
      actor: input.by,
      subjectId: document.id,
      payload: { durability: 'stored' },
      idempotencyKey: `document.stored:${document.id}`,
    });
  }
  return document;
}

const PAPER: HomeUpload = {
  kind: 'certificate',
  segment: 'certificate',
  types: HOME_PAPER_TYPES,
  maxBytes: HOME_PAPER_MAX_BYTES,
};

export async function preparePaper(
  scope: BusinessScope,
  input: PreparePaperRequest & { landlordId: string; propertyId: string; by: Actor },
  store: ObjectStore,
): Promise<SignedUpload & { documentId: string }> {
  const landlord = await requireHome(scope, input.landlordId, input.propertyId);
  return prepareHomeUpload(scope, PAPER, landlord, input, store);
}

/** The bytes are in the store: check they are the file that was named, and file the paper. */
export async function addPaper(
  scope: BusinessScope,
  input: AddPaperRequest & { landlordId: string; propertyId: string; by: Actor },
  store: ObjectStore,
  now: Date,
): Promise<void> {
  await requireHome(scope, input.landlordId, input.propertyId);
  const document = await checkedHomeUpload(scope, PAPER, input, store);
  const paperId = randomUUID();
  const [added] = await scope.tx
    .insert(homePapers)
    .values({
      id: paperId,
      businessId: scope.businessId,
      landlordId: input.landlordId,
      propertyId: input.propertyId,
      kind: input.kind,
      dueOn: input.dueOn,
      documentId: document.id,
      addedBy: input.by,
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: homePapers.id });
  if (!added) return;
  await appendEvent(scope, {
    type: 'home_paper.added',
    actor: input.by,
    subjectId: paperId,
    payload: { propertyId: input.propertyId, kind: input.kind },
    idempotencyKey: `home_paper.added:${paperId}`,
    occurredAt: now,
  });
}

/** A landlord's papers, newest first, each with the file it points at. */
export async function papersOfLandlord(scope: BusinessScope, landlordId: string) {
  return scope.tx
    .select({
      paperId: homePapers.id,
      propertyId: homePapers.propertyId,
      kind: homePapers.kind,
      dueOn: homePapers.dueOn,
      storageKey: documents.storageKey,
      durability: documents.durability,
      erasedAt: documents.erasedAt,
    })
    .from(homePapers)
    .innerJoin(
      documents,
      and(eq(documents.businessId, homePapers.businessId), eq(documents.id, homePapers.documentId)),
    )
    .where(and(eq(homePapers.businessId, scope.businessId), eq(homePapers.landlordId, landlordId)))
    .orderBy(desc(homePapers.createdAt), desc(homePapers.id));
}
