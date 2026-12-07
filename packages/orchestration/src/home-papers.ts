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

const storageKeyOf = (businessId: string, propertyId: string, sha256: string) =>
  `${businessId}/home/${propertyId}/certificate/${sha256}`;

/** The landlord, once the home is one of theirs; otherwise nothing is found. */
export async function requireHome(scope: BusinessScope, landlordId: string, propertyId: string) {
  const landlord = await landlordById(scope, landlordId);
  if (!landlord) throw new LandlordNotFoundError();
  if (!(await homesOf(scope, landlord.partyId)).some((home) => home.propertyId === propertyId))
    throw new LandlordNotFoundError();
  return landlord;
}

export async function preparePaper(
  scope: BusinessScope,
  input: PreparePaperRequest & { landlordId: string; propertyId: string; by: Actor },
  store: ObjectStore,
): Promise<SignedUpload & { documentId: string }> {
  const landlord = await requireHome(scope, input.landlordId, input.propertyId);
  const storageKey = storageKeyOf(scope.businessId, input.propertyId, input.sha256);
  const [held] = await scope.tx
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.storageKey, storageKey)));
  const documentId = held?.id ?? randomUUID();
  if (!held) {
    await scope.tx.insert(documents).values({
      id: documentId,
      businessId: scope.businessId,
      kind: 'certificate',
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
      payload: { kind: 'certificate' },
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

/** The bytes are in the store: check they are the file that was named, and file the paper. */
export async function addPaper(
  scope: BusinessScope,
  input: AddPaperRequest & { landlordId: string; propertyId: string; by: Actor },
  store: ObjectStore,
  now: Date,
): Promise<void> {
  await requireHome(scope, input.landlordId, input.propertyId);
  const [document] = await scope.tx
    .select()
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, input.documentId)));
  if (
    !document ||
    document.kind !== 'certificate' ||
    !document.storageKey.startsWith(storageKeyOf(scope.businessId, input.propertyId, ''))
  )
    throw new LandlordNotFoundError();
  const head = await store.head(document.storageKey);
  if (
    !head ||
    !(HOME_PAPER_TYPES as readonly string[]).includes(head.contentType) ||
    head.byteLength > HOME_PAPER_MAX_BYTES ||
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
