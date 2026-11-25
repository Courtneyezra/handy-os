/**
 * A handyman's quote-page photo (ruling 45): the face the customer's quote page shows for him once
 * he holds the job. The business sets it, as a job photo is filed: ask for a signed upload URL bound
 * to the declared type, size and sha256, PUT the bytes there, then confirm. Confirm checks the bytes
 * are the file that was named and makes the document his profile's photo. The API never takes the
 * bytes.
 *
 * The photo is a `profile_photo` document of his party, not of a job. The same file is one row, so
 * asking again for it reuses the row. It is not a kept record: erasure of his party removes it.
 */
import { randomUUID } from 'node:crypto';
import { isUuid, type Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import type { ObjectStore, SignedUpload } from '@handy-os/money';
import { and, eq } from 'drizzle-orm';
import { ensureImageVariants } from './image-variants';
import { documentUploaded, signDocumentRead } from './storage';

const { contractorProfiles, documents } = schema;

const PHOTO_TYPE = /^image\/(jpeg|png|webp)$/;
const SHA256 = /^[a-f0-9]{64}$/;
/** The largest photo taken. */
export const PROFILE_PHOTO_MAX_BYTES = 8 * 1024 * 1024;

/** Why a profile photo was refused. */
export type ProfilePhotoRefusal = 'no_profile' | 'invalid' | 'not_found' | 'not_uploaded';

export class ProfilePhotoError extends Error {
  constructor(readonly refusal: ProfilePhotoRefusal) {
    super(`the profile photo was refused: ${refusal}`);
    this.name = 'ProfilePhotoError';
  }
}

/** The key a profile photo's bytes are stored under: the business and the party are in it. */
export const profilePhotoStorageKey = (businessId: string, partyId: string, sha256: string): string =>
  `${businessId}/party/${partyId}/profile_photo/${sha256}`;

async function profileOf(scope: BusinessScope, partyId: string): Promise<{ id: string }> {
  if (!isUuid(partyId)) throw new ProfilePhotoError('no_profile');
  const [profile] = await scope.tx
    .select({ id: contractorProfiles.id })
    .from(contractorProfiles)
    .where(and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.partyId, partyId)));
  if (!profile) throw new ProfilePhotoError('no_profile');
  return profile;
}

/** Ask to upload his photo: the document is recorded `local_only` and a signed URL is returned. */
export async function prepareProfilePhoto(
  scope: BusinessScope,
  input: { partyId: string; contentType: string; byteLength: number; sha256: string; by: Actor },
  store: ObjectStore,
): Promise<SignedUpload & { documentId: string }> {
  const contentType = input.contentType.toLowerCase();
  const sha256 = input.sha256.toLowerCase();
  if (!PHOTO_TYPE.test(contentType) || !SHA256.test(sha256)) throw new ProfilePhotoError('invalid');
  if (
    !Number.isInteger(input.byteLength) ||
    input.byteLength <= 0 ||
    input.byteLength > PROFILE_PHOTO_MAX_BYTES
  )
    throw new ProfilePhotoError('invalid');
  await profileOf(scope, input.partyId);
  const storageKey = profilePhotoStorageKey(scope.businessId, input.partyId, sha256);
  const [held] = await scope.tx
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.storageKey, storageKey)));
  const documentId = held?.id ?? randomUUID();
  if (!held) {
    await scope.tx.insert(documents).values({
      id: documentId,
      businessId: scope.businessId,
      kind: 'profile_photo',
      storageKey,
      durability: 'local_only',
      contentHash: sha256,
      // Kept while he works with the business; never swept by retention, removed by erasure.
      retentionClass: 'job_record',
      partyId: input.partyId,
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: input.by,
      subjectId: documentId,
      payload: { kind: 'profile_photo' },
      idempotencyKey: `document.recorded:${storageKey}`,
      partyId: input.partyId,
    });
  }
  const signed = await store.signUpload({ storageKey, contentType, byteLength: input.byteLength, sha256 });
  return { documentId, ...signed };
}

/**
 * The bytes are in the store: check they are the file that was named, mark the document stored when
 * the store is the durable one, and make it his profile's photo. Answers a signed read URL for it.
 */
export async function confirmProfilePhoto(
  scope: BusinessScope,
  input: { partyId: string; documentId: string; by: Actor },
  store: ObjectStore,
  now: Date = new Date(),
): Promise<{ photoUrl: string | null }> {
  const profile = await profileOf(scope, input.partyId);
  if (!isUuid(input.documentId)) throw new ProfilePhotoError('not_found');
  const [document] = await scope.tx
    .select({
      id: documents.id,
      kind: documents.kind,
      partyId: documents.partyId,
      storageKey: documents.storageKey,
      contentHash: documents.contentHash,
      durability: documents.durability,
    })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, input.documentId)));
  if (!document || document.kind !== 'profile_photo' || document.partyId !== input.partyId)
    throw new ProfilePhotoError('not_found');
  const head = await store.head(document.storageKey);
  if (!head || !PHOTO_TYPE.test(head.contentType) || head.byteLength > PROFILE_PHOTO_MAX_BYTES)
    throw new ProfilePhotoError('not_uploaded');
  if (!(await documentUploaded({ durability: 'local_only', get: store.get.bind(store) }, document)))
    throw new ProfilePhotoError('not_uploaded');

  let durability = document.durability;
  if (store.durability === 'stored' && durability !== 'stored') {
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
      partyId: input.partyId,
    });
    durability = 'stored';
  }
  // His face on the quote page is a small square: make its web-sized copy once, here.
  await ensureImageVariants(scope, document, store, input.by);

  await scope.tx
    .update(contractorProfiles)
    .set({ photoDocumentId: document.id, updatedBy: input.by, updatedAt: now })
    .where(and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.id, profile.id)));
  await appendEvent(scope, {
    type: 'contractor.profile_set',
    actor: input.by,
    subjectId: profile.id,
    payload: { partyId: input.partyId },
    idempotencyKey: `contractor.profile_set:${profile.id}:photo:${document.id}`,
    occurredAt: now,
    partyId: input.partyId,
  });
  return { photoUrl: await signDocumentRead(store, { storageKey: document.storageKey, durability }) };
}

/** A signed read URL for each party's profile photo, keyed by party; absent when he has none. */
export async function profilePhotoUrls(
  scope: BusinessScope,
  partyIds: readonly string[],
  store: ObjectStore | undefined,
): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  if (!store || partyIds.length === 0) return urls;
  const rows = await scope.tx
    .select({
      partyId: contractorProfiles.partyId,
      storageKey: documents.storageKey,
      durability: documents.durability,
      erasedAt: documents.erasedAt,
    })
    .from(contractorProfiles)
    .innerJoin(
      documents,
      and(
        eq(documents.businessId, contractorProfiles.businessId),
        eq(documents.id, contractorProfiles.photoDocumentId),
      ),
    )
    .where(eq(contractorProfiles.businessId, scope.businessId));
  for (const row of rows) {
    if (!partyIds.includes(row.partyId) || row.erasedAt) continue;
    const url = await signDocumentRead(store, row);
    if (url) urls.set(row.partyId, url);
  }
  return urls;
}
