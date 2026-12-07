/**
 * A let home's file: where the stopcock, meters, fuse box, boiler and alarms are, and an inventory of
 * what is in the home. This is the one place either is written. The landlord and Ben write it; the
 * job sheet and both of their pages read it through `homeFilesOf`, and the desk reads the words of a
 * tenant's own home in @handy-os/desk `noteTenantHome`. An item's photo is
 * filed as a job photo is: ask for a signed upload URL bound to the declared type, size and sha256,
 * PUT the bytes there, then add the item with the document's id. The photo is a `certificate`
 * document, a kept record as a home's papers are: it shows an appliance, never a person.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  HOME_ITEM_PHOTO_TYPES,
  HOME_ITEM_PHOTO_MAX_BYTES,
  HOME_PLACE_KINDS,
  type Actor,
  type AddItemRequest,
  type HomeFileView,
  type PrepareItemPhotoRequest,
  type SetPlaceRequest,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { LandlordNotFoundError, LandlordRefusedError } from '@handy-os/identity';
import type { ObjectStore, SignedUpload } from '@handy-os/money';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { requireHome } from './home-papers';
import { documentUploaded } from './storage';

const { documents, homeItems, homePlaces, properties } = schema;

const photoKeyOf = (businessId: string, propertyId: string, sha256: string) =>
  `${businessId}/home/${propertyId}/item/${sha256}`;

/** Writes where a thing is. The same words again change nothing and record nothing. */
export async function setHomePlace(
  scope: BusinessScope,
  input: SetPlaceRequest & { landlordId: string; propertyId: string; by: Actor },
  now: Date,
): Promise<void> {
  await requireHome(scope, input.landlordId, input.propertyId);
  const [held] = await scope.tx
    .select()
    .from(homePlaces)
    .where(
      and(
        eq(homePlaces.businessId, scope.businessId),
        eq(homePlaces.propertyId, input.propertyId),
        eq(homePlaces.kind, input.kind),
      ),
    );
  if (held && !held.redactedAt && held.location === input.where && held.note === input.note) return;
  const placeId = held?.id ?? randomUUID();
  if (held)
    await scope.tx
      .update(homePlaces)
      .set({ location: input.where, note: input.note, updatedBy: input.by, updatedAt: now, redactedAt: null })
      .where(and(eq(homePlaces.businessId, scope.businessId), eq(homePlaces.id, held.id)));
  else
    await scope.tx.insert(homePlaces).values({
      id: placeId,
      businessId: scope.businessId,
      landlordId: input.landlordId,
      propertyId: input.propertyId,
      kind: input.kind,
      location: input.where,
      note: input.note,
      updatedBy: input.by,
      updatedAt: now,
    });
  await appendEvent(scope, {
    type: 'home_place.set',
    actor: input.by,
    subjectId: placeId,
    payload: { propertyId: input.propertyId, kind: input.kind },
    // A place is written again and again, so each write is keyed by its moment and its words: two
    // different writes in one millisecond are two events, and a retried one is the same event.
    idempotencyKey: `home_place.set:${placeId}:${now.toISOString()}:${createHash('sha256')
      .update(`${input.where}\n${input.note}`)
      .digest('hex')
      .slice(0, 16)}`,
    occurredAt: now,
  });
}

/** A signed upload for an item's photo, bound to the file that was named. */
export async function prepareItemPhoto(
  scope: BusinessScope,
  input: PrepareItemPhotoRequest & { landlordId: string; propertyId: string; by: Actor },
  store: ObjectStore,
): Promise<SignedUpload & { documentId: string }> {
  const landlord = await requireHome(scope, input.landlordId, input.propertyId);
  const storageKey = photoKeyOf(scope.businessId, input.propertyId, input.sha256);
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

/** The photo's bytes are in the store and are the file that was named: its document, or a refusal. */
async function uploadedPhoto(
  scope: BusinessScope,
  propertyId: string,
  documentId: string,
  store: ObjectStore,
  by: Actor,
): Promise<string> {
  const [document] = await scope.tx
    .select()
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, documentId)));
  if (
    !document ||
    document.kind !== 'certificate' ||
    !document.storageKey.startsWith(photoKeyOf(scope.businessId, propertyId, ''))
  )
    throw new LandlordNotFoundError();
  const head = await store.head(document.storageKey);
  if (
    !head ||
    !(HOME_ITEM_PHOTO_TYPES as readonly string[]).includes(head.contentType) ||
    head.byteLength > HOME_ITEM_PHOTO_MAX_BYTES ||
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
      actor: by,
      subjectId: document.id,
      payload: { durability: 'stored' },
      idempotencyKey: `document.stored:${document.id}`,
    });
  }
  return document.id;
}

export async function addHomeItem(
  scope: BusinessScope,
  input: AddItemRequest & { landlordId: string; propertyId: string; by: Actor },
  now: Date,
  store?: ObjectStore,
): Promise<string> {
  await requireHome(scope, input.landlordId, input.propertyId);
  let photoId: string | null = null;
  if (input.photoDocumentId) {
    if (!store) throw new LandlordRefusedError('paper_not_uploaded');
    photoId = await uploadedPhoto(scope, input.propertyId, input.photoDocumentId, store, input.by);
  }
  const itemId = randomUUID();
  await scope.tx.insert(homeItems).values({
    id: itemId,
    businessId: scope.businessId,
    landlordId: input.landlordId,
    propertyId: input.propertyId,
    item: input.item,
    make: input.make,
    model: input.model,
    year: input.year,
    photoId,
    addedBy: input.by,
    createdAt: now,
  });
  await appendEvent(scope, {
    type: 'home_item.added',
    actor: input.by,
    subjectId: itemId,
    payload: { propertyId: input.propertyId },
    idempotencyKey: `home_item.added:${itemId}`,
    occurredAt: now,
  });
  return itemId;
}

/** Takes an item off the inventory. One already taken off, or not on this home, is not found. */
export async function removeHomeItem(
  scope: BusinessScope,
  input: { landlordId: string; propertyId: string; itemId: string; by: Actor },
  now: Date,
): Promise<void> {
  await requireHome(scope, input.landlordId, input.propertyId);
  const [removed] = await scope.tx
    .update(homeItems)
    .set({ removedAt: now, removedBy: input.by })
    .where(
      and(
        eq(homeItems.businessId, scope.businessId),
        eq(homeItems.id, input.itemId),
        eq(homeItems.propertyId, input.propertyId),
        isNull(homeItems.removedAt),
      ),
    )
    .returning({ id: homeItems.id });
  if (!removed) throw new LandlordNotFoundError();
  await appendEvent(scope, {
    type: 'home_item.removed',
    actor: input.by,
    subjectId: removed.id,
    payload: { propertyId: input.propertyId },
    idempotencyKey: `home_item.removed:${removed.id}`,
    occurredAt: now,
  });
}

const kindOrder = (kind: string) => HOME_PLACE_KINDS.indexOf(kind as (typeof HOME_PLACE_KINDS)[number]);

/** What reads a stored photo's short-lived address: the caller's store and the request's origin. */
export type PhotoSigner = (document: {
  storageKey: string;
  durability: string;
  erasedAt: Date | null;
}) => Promise<string | null>;

const emptyFile = (): HomeFileView => ({
  access: { getting_in: null, parking: null },
  places: [],
  inventory: [],
});

/**
 * What is on file for each of the homes, in two reads of the file and one of the properties: places
 * in the order the page lists them, items oldest first. Words erased under a request are not read.
 */
export async function homeFilesOf(
  scope: BusinessScope,
  propertyIds: readonly string[],
  sign?: PhotoSigner,
): Promise<Map<string, HomeFileView>> {
  const files = new Map(propertyIds.map((id) => [id, emptyFile()]));
  if (!propertyIds.length) return files;
  const ids = [...propertyIds];
  const notes = await scope.tx
    .select({ id: properties.id, accessNotes: properties.accessNotes, parkingNotes: properties.parkingNotes })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), inArray(properties.id, ids)));
  for (const note of notes)
    files.get(note.id)!.access = { getting_in: note.accessNotes, parking: note.parkingNotes };
  const places = await scope.tx
    .select()
    .from(homePlaces)
    .where(
      and(
        eq(homePlaces.businessId, scope.businessId),
        inArray(homePlaces.propertyId, ids),
        isNull(homePlaces.redactedAt),
      ),
    );
  for (const place of places.toSorted((a, b) => kindOrder(a.kind) - kindOrder(b.kind)))
    files.get(place.propertyId)!.places.push({
      kind: place.kind,
      where: place.location,
      note: place.note,
      updatedAt: place.updatedAt.toISOString(),
    });
  const items = await scope.tx
    .select({ item: homeItems, document: documents })
    .from(homeItems)
    .leftJoin(
      documents,
      and(eq(documents.businessId, homeItems.businessId), eq(documents.id, homeItems.photoId)),
    )
    .where(
      and(
        eq(homeItems.businessId, scope.businessId),
        inArray(homeItems.propertyId, ids),
        isNull(homeItems.removedAt),
        isNull(homeItems.redactedAt),
      ),
    )
    .orderBy(asc(homeItems.createdAt), asc(homeItems.id));
  for (const { item, document } of items) {
    // A signer reads the store, not the database, so these are not queries on the transaction.
    const photoUrl = document && sign && !document.erasedAt ? await sign(document) : null;
    files.get(item.propertyId)!.inventory.push({
      itemId: item.id,
      item: item.item,
      make: item.make,
      model: item.model,
      year: item.year,
      photoUrl,
    });
  }
  return files;
}

export async function homeFileOf(
  scope: BusinessScope,
  propertyId: string,
  sign?: PhotoSigner,
): Promise<HomeFileView> {
  return (await homeFilesOf(scope, [propertyId], sign)).get(propertyId)!;
}
