/**
 * The papers kept for a let home (gas safety, electrical and energy certificates), each with the date
 * it runs out. A file is filed as a job photo is: ask for a signed upload URL bound to the declared
 * type, size and sha256, PUT the bytes there, then add the paper. A paper is a `certificate`
 * document, a kept record.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  HOME_PAPER_MAX_BYTES,
  RENTAL_UPDATE_REMINDER_DAY,
  HOME_PAPER_TYPES,
  type Actor,
  type AddPaperRequest,
  type PreparePaperRequest,
  type SetHomeFactsRequest,
} from '@handy-os/contracts';
import { appendEvent, enqueueJob, lockBusinessCapacity, schema, type BusinessScope } from '@handy-os/db';
import { homesOf, landlordById, LandlordNotFoundError, LandlordRefusedError } from '@handy-os/identity';
import { activePlanHomeIds, type ObjectStore, type SignedUpload } from '@handy-os/money';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { documentUploaded } from './storage';

const { documents, homePapers, properties } = schema;

/**
 * The rental-database pack is part of the landlord plan: a landlord's own filing, their answers and
 * their reminders cover the homes on their running plan only.
 */
export async function requirePlanHome(scope: BusinessScope, landlordId: string, propertyId: string) {
  const landlord = await requireHome(scope, landlordId, propertyId);
  if (!(await activePlanHomeIds(scope, landlordId)).includes(propertyId))
    throw new LandlordRefusedError('not_on_plan');
  return landlord;
}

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
  input: PreparePaperRequest & { landlordId: string; propertyId: string; by: Actor; planOnly?: boolean },
  store: ObjectStore,
): Promise<SignedUpload & { documentId: string }> {
  const landlord = input.planOnly
    ? await requirePlanHome(scope, input.landlordId, input.propertyId)
    : await requireHome(scope, input.landlordId, input.propertyId);
  return prepareHomeUpload(scope, PAPER, landlord, input, store);
}

/**
 * Put bytes the desk already holds, a photo or PDF from a chat, where `addPaper` reads a paper
 * from: the same record and key as the page's signed upload makes.
 */
export async function storePaperBytes(
  scope: BusinessScope,
  input: { landlordId: string; propertyId: string; by: Actor; bytes: Uint8Array; contentType: string },
  store: ObjectStore,
): Promise<string> {
  const landlord = await requirePlanHome(scope, input.landlordId, input.propertyId);
  const sha256 = createHash('sha256').update(input.bytes).digest('hex');
  const { documentId } = await prepareHomeUpload(
    scope,
    PAPER,
    landlord,
    {
      propertyId: input.propertyId,
      contentType: input.contentType,
      byteLength: input.bytes.byteLength,
      sha256,
      by: input.by,
    },
    store,
  );
  const [document] = await scope.tx
    .select({ storageKey: documents.storageKey })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, documentId)));
  await store.put(document!.storageKey, input.bytes, input.contentType);
  return documentId;
}

/** The bytes are in the store: check they are the file that was named, and file the paper. */
export async function addPaper(
  scope: BusinessScope,
  input: AddPaperRequest & { landlordId: string; propertyId: string; by: Actor; planOnly?: boolean },
  store: ObjectStore,
  now: Date,
): Promise<void> {
  if (input.planOnly) await requirePlanHome(scope, input.landlordId, input.propertyId);
  else await requireHome(scope, input.landlordId, input.propertyId);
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
      issuedOn: input.issuedOn ?? null,
      reference: input.reference ?? null,
      givenToTenant: input.givenToTenant ?? null,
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
  // Told at once that the entry needs updating, and again if it has not been by day 21. Whether the
  // home is on the plan is checked when each is due, so a home that is off it then is not told.
  await enqueueJob(
    scope,
    {
      type: 'home_paper.notice',
      payload: { paperId, notice: 'filed' },
      dedupeKey: `home_paper.filed:${paperId}`,
      runAt: now,
    },
    now,
  );
  await enqueueJob(
    scope,
    {
      type: 'home_paper.notice',
      payload: { paperId, notice: 'update_due' },
      dedupeKey: `home_paper.update_due:${paperId}`,
      runAt: new Date(now.getTime() + RENTAL_UPDATE_REMINDER_DAY * 86_400_000),
    },
    now,
  );
}

/** Which of these papers the landlord has said they updated their entry for. */
export async function entriesUpdated(scope: BusinessScope, paperIds: string[]): Promise<Set<string>> {
  if (paperIds.length === 0) return new Set();
  const rows = await scope.tx
    .select({ id: schema.events.subjectId })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'home_paper.entry_updated'),
        inArray(schema.events.subjectId, paperIds),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/** The landlord's word that their entry is updated for a paper: its day-21 reminder is then not sent. */
export async function markEntryUpdated(
  scope: BusinessScope,
  input: { landlordId: string; propertyId: string; paperId: string; by: Actor },
  now: Date,
): Promise<void> {
  await requirePlanHome(scope, input.landlordId, input.propertyId);
  const [paper] = await scope.tx
    .select({ id: homePapers.id })
    .from(homePapers)
    .where(
      and(
        eq(homePapers.businessId, scope.businessId),
        eq(homePapers.id, input.paperId),
        eq(homePapers.landlordId, input.landlordId),
        eq(homePapers.propertyId, input.propertyId),
      ),
    );
  if (!paper) throw new LandlordNotFoundError();
  if ((await entriesUpdated(scope, [paper.id])).has(paper.id)) return;
  await appendEvent(scope, {
    type: 'home_paper.entry_updated',
    actor: input.by,
    subjectId: paper.id,
    payload: { propertyId: input.propertyId },
    idempotencyKey: `home_paper.entry_updated:${paper.id}`,
    occurredAt: now,
  });
}

/**
 * The landlord's word of how many bedrooms a home has, what form of dwelling it is and whether it has no gas
 * supply: the answers no paper gives. The same words again change nothing and record nothing.
 */
export async function setHomeFacts(
  scope: BusinessScope,
  input: SetHomeFactsRequest & { landlordId: string; propertyId: string; by: Actor },
  now: Date,
): Promise<void> {
  await requirePlanHome(scope, input.landlordId, input.propertyId);
  const [held] = await scope.tx
    .select({
      bedrooms: properties.bedrooms,
      letRooms: properties.letRooms,
      noGas: properties.noGas,
      dwellingType: properties.propertyType,
    })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, input.propertyId)));
  if (
    held &&
    held.bedrooms === input.bedrooms &&
    held.letRooms === input.letRooms &&
    held.noGas === input.noGas &&
    held.dwellingType === input.dwellingType
  )
    return;
  // A booked home visit's length comes from the let-room count, so a change to it waits for a growth save that
  // is reading room. A write that leaves the count as read never writes it, so a stale read cannot undo a
  // correction made since without the lock.
  const letRoomsChanged = held !== undefined && held.letRooms !== input.letRooms;
  if (letRoomsChanged) await lockBusinessCapacity(scope);
  await scope.tx
    .update(properties)
    .set({
      bedrooms: input.bedrooms,
      ...(letRoomsChanged ? { letRooms: input.letRooms } : {}),
      noGas: input.noGas,
      propertyType: input.dwellingType,
    })
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, input.propertyId)));
  await appendEvent(scope, {
    type: 'home_facts.set',
    actor: input.by,
    subjectId: input.propertyId,
    payload: { propertyId: input.propertyId },
    // Each change is its own event; a repeat of the held values returns before this point.
    idempotencyKey: `home_facts.set:${input.propertyId}:${randomUUID()}`,
    occurredAt: now,
  });
}

/**
 * Ben's correction of how many rooms a home lets on their own (null: one household), written as the
 * landlord's own word is. The same count again changes nothing and records nothing.
 */
export async function correctLetRooms(
  scope: BusinessScope,
  input: { propertyId: string; letRooms: number | null; by: Actor },
  now: Date,
): Promise<void> {
  const [held] = await scope.tx
    .select({ letRooms: properties.letRooms })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, input.propertyId)));
  if (!held) throw new LandlordNotFoundError();
  if (held.letRooms === input.letRooms) return;
  await lockBusinessCapacity(scope);
  await scope.tx
    .update(properties)
    .set({ letRooms: input.letRooms })
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, input.propertyId)));
  await appendEvent(scope, {
    type: 'home_facts.set',
    actor: input.by,
    subjectId: input.propertyId,
    payload: { propertyId: input.propertyId },
    idempotencyKey: `home_facts.set:${input.propertyId}:${randomUUID()}`,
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
      issuedOn: homePapers.issuedOn,
      reference: homePapers.reference,
      givenToTenant: homePapers.givenToTenant,
      createdAt: homePapers.createdAt,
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
