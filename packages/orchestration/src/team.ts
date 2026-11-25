/**
 * The team on the quote page's price card, and the page's Wistia videos: what the customer sees of
 * the people behind the business. Both are curated by the business (the founder or Ben,
 * `showcase.manage`), never by a handyman, and both stay hidden while empty.
 *
 * A team member is a first name, a short role and a photo. The photo is a `team_photo` document in
 * the one object store, uploaded as a gallery example is: ask for a signed upload URL bound to the
 * declared type, size and sha256, PUT the bytes there, then confirm. Confirm checks the bytes are the
 * file that was named and adds the person to the end of the team, the `quoting.team` setting. The
 * team's order, names and membership change only through that setting, so its history is the
 * settings' own. The API never takes the bytes. A person carries no rating, no job count and no
 * check: the page's claims about the business come from its own settings.
 *
 * The videos are the `quoting.videos` setting: Wistia media ids with the shape of their frame, a
 * poster and a caption. Nothing of a video is stored here but those words.
 */
import { randomUUID } from 'node:crypto';
import {
  isUuid,
  TEAM_MAX,
  TEAM_PHOTO_MAX_BYTES,
  TEAM_PHOTO_TYPES,
  type Actor,
  type ImageVariants,
  type QuoteVideo,
  type TeamMember,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import type { ObjectStore, SignedUpload } from '@handy-os/money';
import { loadTeam, setQuotingSetting } from '@handy-os/quoting';
import { and, eq, inArray } from 'drizzle-orm';
import { ensureImageVariants, recordedVariants } from './image-variants';
import { documentUploaded, signDocumentRead } from './storage';

const { documents } = schema;
const SHA256 = /^[a-f0-9]{64}$/;

/** Why a team change was refused. */
export type TeamRefusal = 'invalid' | 'not_found' | 'not_uploaded' | 'full';

export class TeamError extends Error {
  constructor(readonly refusal: TeamRefusal) {
    super(`the team change was refused: ${refusal}`);
    this.name = 'TeamError';
  }
}

const isPhotoType = (type: string): boolean => (TEAM_PHOTO_TYPES as readonly string[]).includes(type);

/** The key a team photo's bytes are stored under: the business is in it. */
export const teamPhotoStorageKey = (businessId: string, sha256: string): string =>
  `${businessId}/business/team_photo/${sha256}`;

/** Ask to upload a team photo: the document is recorded `local_only` and a signed URL is returned. */
export async function prepareTeamPhoto(
  scope: BusinessScope,
  input: { contentType: string; byteLength: number; sha256: string; by: Actor },
  store: ObjectStore,
): Promise<SignedUpload & { documentId: string }> {
  const contentType = input.contentType.toLowerCase();
  const sha256 = input.sha256.toLowerCase();
  if (!isPhotoType(contentType) || !SHA256.test(sha256)) throw new TeamError('invalid');
  if (!Number.isInteger(input.byteLength) || input.byteLength <= 0 || input.byteLength > TEAM_PHOTO_MAX_BYTES)
    throw new TeamError('invalid');
  const storageKey = teamPhotoStorageKey(scope.businessId, sha256);
  const [held] = await scope.tx
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.storageKey, storageKey)));
  const documentId = held?.id ?? randomUUID();
  if (!held) {
    await scope.tx.insert(documents).values({
      id: documentId,
      businessId: scope.businessId,
      kind: 'team_photo',
      storageKey,
      durability: 'local_only',
      contentHash: sha256,
      // Kept while the person is shown for the business; never swept by retention.
      retentionClass: 'job_record',
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: input.by,
      subjectId: documentId,
      payload: { kind: 'team_photo' },
      idempotencyKey: `document.recorded:${storageKey}`,
    });
  }
  const signed = await store.signUpload({ storageKey, contentType, byteLength: input.byteLength, sha256 });
  return { documentId, ...signed };
}

/**
 * The bytes are in the store: check they are the photo that was named, mark the document stored
 * when the store is the durable one, and add the person to the end of the team. A photo already on
 * the team keeps its place and takes the new name and role.
 */
export async function confirmTeamMember(
  scope: BusinessScope,
  input: { documentId: string; firstName: string; role: string; by: Actor },
  store: ObjectStore,
): Promise<void> {
  if (!isUuid(input.documentId)) throw new TeamError('not_found');
  const [document] = await scope.tx
    .select({
      id: documents.id,
      kind: documents.kind,
      storageKey: documents.storageKey,
      contentHash: documents.contentHash,
      durability: documents.durability,
      erasedAt: documents.erasedAt,
    })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, input.documentId)));
  if (!document || document.kind !== 'team_photo' || document.erasedAt) throw new TeamError('not_found');
  const head = await store.head(document.storageKey);
  if (!head || !isPhotoType(head.contentType) || head.byteLength > TEAM_PHOTO_MAX_BYTES)
    throw new TeamError('not_uploaded');
  if (!(await documentUploaded({ durability: 'local_only', get: store.get.bind(store) }, document)))
    throw new TeamError('not_uploaded');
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
  // A face on the price card is a small square: make its web-sized copy once, here.
  await ensureImageVariants(scope, { ...document, partyId: null }, store, input.by);
  const { members } = await loadTeam(scope);
  const member: TeamMember = {
    documentId: document.id,
    firstName: input.firstName.trim(),
    role: input.role.trim(),
  };
  const at = members.findIndex((held) => held.documentId === document.id);
  if (at < 0 && members.length >= TEAM_MAX) throw new TeamError('full');
  await setTeam(
    scope,
    at < 0 ? [...members, member] : members.map((held, i) => (i === at ? member : held)),
    input.by,
  );
}

/**
 * The team as it should now stand: every person named must already be on it (a new one comes in
 * only by upload), and one left out is removed. Their photo stays in the store as the record.
 */
export async function arrangeTeam(
  scope: BusinessScope,
  input: { members: ReadonlyArray<TeamMember>; by: Actor },
): Promise<void> {
  const { members } = await loadTeam(scope);
  const held = new Set(members.map((member) => member.documentId));
  const ids = input.members.map((member) => member.documentId);
  if (new Set(ids).size !== ids.length || ids.some((id) => !held.has(id))) throw new TeamError('invalid');
  await setTeam(
    scope,
    input.members.map((member) => ({
      documentId: member.documentId,
      firstName: member.firstName.trim(),
      role: member.role.trim(),
    })),
    input.by,
  );
}

async function setTeam(scope: BusinessScope, members: TeamMember[], by: Actor): Promise<void> {
  await setQuotingSetting(scope, 'quoting.team', { members }, by);
}

/**
 * The team members whose photos can be read, in order, each with its stored file. A member whose
 * photo was erased is left out.
 */
export async function teamFiles(
  scope: BusinessScope,
): Promise<Array<TeamMember & { storageKey: string; durability: string; variants: ImageVariants }>> {
  const { members } = await loadTeam(scope);
  if (!members.length) return [];
  const rows = await scope.tx
    .select({
      id: documents.id,
      kind: documents.kind,
      storageKey: documents.storageKey,
      durability: documents.durability,
      imageVariants: documents.imageVariants,
      erasedAt: documents.erasedAt,
    })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        inArray(
          documents.id,
          members.map((member) => member.documentId),
        ),
      ),
    );
  const files = new Map(
    rows.filter((row) => row.kind === 'team_photo' && !row.erasedAt).map((row) => [row.id, row]),
  );
  return members.flatMap((member) => {
    const file = files.get(member.documentId);
    return file
      ? [
          {
            ...member,
            storageKey: file.storageKey,
            durability: file.durability,
            variants: recordedVariants(file.imageVariants),
          },
        ]
      : [];
  });
}

/** A short-lived read of one team member's photo, or null when it is not on the team. */
export async function teamPhotoRead(
  scope: BusinessScope,
  documentId: string,
  store: ObjectStore,
): Promise<string | null> {
  if (!isUuid(documentId)) return null;
  const file = (await teamFiles(scope)).find((member) => member.documentId === documentId);
  return file ? signDocumentRead(store, file) : null;
}

/** Set the quote page's Wistia videos as they should now stand; an empty list hides them. */
export async function setQuoteVideos(
  scope: BusinessScope,
  items: ReadonlyArray<QuoteVideo>,
  by: Actor,
): Promise<void> {
  await setQuotingSetting(scope, 'quoting.videos', { items: [...items] }, by);
}
