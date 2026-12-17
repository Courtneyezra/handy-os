/**
 * A home visit on site: the handyman starts it, walks the home room by room, does small fixes with a
 * photo before and after, and finishes only once nothing on the checklist is missing. Finishing
 * plans the next visit and queues the landlord's report and a price for anything that needs more.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  greetingFirstName,
  HOME_VISIT_VIDEO_MAX_BYTES,
  isUuid,
  isVisitVideoType,
  partyActor,
  type Actor,
  type HandymanVisitView,
  type RoomDraft,
  type SaveVisitCheckRequest,
  type VisitPhotoUploadResult,
  type VisitReportView,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import {
  HOME_VISIT_FIX_MINUTES,
  HOME_VISIT_PAY_PENCE,
  HOME_VISIT_ROOMS,
  HOME_VISIT_WALK,
  HOME_VISIT_SAFETY_CHECKS,
  isLetRoomLine,
  mayBeNotHere,
  nextHomeVisitDue,
  noticeInTime,
  roomsForLetRooms,
  suggestedUpkeep,
  visitLineGaps,
} from '@handy-os/domain';
import { addressLine, homesOf, landlordById } from '@handy-os/identity';
import { openLandlordRepair } from './landlord-repair';
import { addHomeItem, homeFileOf, setHomePlace } from './home-file';
import { readUpkeepScoreEnabled } from './settings';
import {
  HomeVisitNotFoundError,
  HomeVisitRefused,
  homeVisitById,
  lockHomeVisit,
  planHomeVisit,
  SLOT_TIMES,
  ukDay,
  ukInstant,
  visitOfReportLink,
  type HomeVisitRow,
} from '@handy-os/scheduling';
import { and, asc, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { markWishDone, returnUndoneWishes, visitWishes } from './home-issues';
import { documentUploaded, signDocumentRead, type ObjectStore } from './storage';

const { documents, homeVisitChecks, homeVisits, parties, properties, tenancies, businesses } = schema;

type CheckRow = typeof homeVisitChecks.$inferSelect;

const PHOTO_TYPE = /^image\/(jpeg|png|webp)$/;
const PHOTO_BYTES = 8 * 1024 * 1024;

/** What one upload of a visit may be: a photo of a room or a fix, or a narrated clip of a room. */
const MEDIA = {
  photo: { kind: 'visit_photo', allowed: (type: string) => PHOTO_TYPE.test(type), maxBytes: PHOTO_BYTES },
  video: {
    kind: 'visit_video',
    allowed: (type: string) => isVisitVideoType(type),
    maxBytes: HOME_VISIT_VIDEO_MAX_BYTES,
  },
} as const;

const checksOf = (scope: BusinessScope, visitId: string): Promise<CheckRow[]> =>
  scope.tx
    .select()
    .from(homeVisitChecks)
    .where(and(eq(homeVisitChecks.businessId, scope.businessId), eq(homeVisitChecks.visitId, visitId)))
    .orderBy(asc(homeVisitChecks.position));

/** Rooms first, as they are walked, then the alarms and damp. */
const inWalkingOrder = (rows: CheckRow[]) =>
  [...rows].sort((a, b) => Number(a.kind !== 'room') - Number(b.kind !== 'room') || a.position - b.position);

/** The visit, when it is booked for this handyman or he finished it; nobody else learns it exists. */
async function handymanVisit(
  scope: BusinessScope,
  visitId: string,
  partyId: string,
  lock = false,
): Promise<HomeVisitRow> {
  if (!isUuid(visitId)) throw new HomeVisitNotFoundError();
  const visit = lock ? await lockHomeVisit(scope, visitId) : await homeVisitById(scope, visitId);
  if (!visit || visit.contractorPartyId !== partyId) throw new HomeVisitNotFoundError();
  return visit;
}

/** The visit, started and not yet finished: what its checklist can be written on. */
async function underWay(scope: BusinessScope, visitId: string, partyId: string): Promise<HomeVisitRow> {
  const visit = await handymanVisit(scope, visitId, partyId, true);
  if (visit.status !== 'booked') throw new HomeVisitRefused('not_open');
  if (!visit.startedAt) throw new HomeVisitRefused('not_started');
  return visit;
}

const livingAt = (scope: BusinessScope, propertyId: string) =>
  scope.tx
    .select({ tenancyId: tenancies.id, givenName: tenancies.givenName })
    .from(tenancies)
    .where(
      and(
        eq(tenancies.businessId, scope.businessId),
        eq(tenancies.propertyId, propertyId),
        isNull(tenancies.endedAt),
        isNull(tenancies.redactedAt),
      ),
    )
    .orderBy(asc(tenancies.startedAt), asc(tenancies.id));

/** Why a booked visit cannot be started now, or null. */
async function startBlock(
  scope: BusinessScope,
  visit: HomeVisitRow,
  now: Date,
): Promise<'not_the_day' | 'tenant_not_told' | null> {
  if (visit.day !== ukDay(now)) return 'not_the_day';
  const startsAt = ukInstant(visit.day, SLOT_TIMES[visit.slot!].start);
  const inTime = new Set(
    visit.notices
      .filter((notice) => noticeInTime(new Date(notice.sentAt), startsAt))
      .map((notice) => notice.tenancyId),
  );
  const living = await livingAt(scope, visit.propertyId);
  return living.every((tenancy) => inTime.has(tenancy.tenancyId)) ? null : 'tenant_not_told';
}

async function addCheck(
  scope: BusinessScope,
  visitId: string,
  check: { position: number; kind: CheckRow['kind']; name: string },
  by: Actor,
): Promise<void> {
  const checkId = randomUUID();
  await scope.tx
    .insert(homeVisitChecks)
    .values({ id: checkId, businessId: scope.businessId, visitId, ...check });
  await appendEvent(scope, {
    type: 'home_visit_check.added',
    actor: by,
    subjectId: checkId,
    payload: { visitId, kind: check.kind },
    idempotencyKey: `home_visit_check.added:${checkId}`,
  });
}

/** The rooms the visit before found in the home, or the usual ones for its first. */
async function roomsOf(scope: BusinessScope, visit: HomeVisitRow): Promise<readonly string[]> {
  const [home] = await scope.tx
    .select({ letRooms: properties.letRooms })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, visit.propertyId)));
  return roomsForLetRooms(await roomsOfLastVisit(scope, visit), home?.letRooms ?? null);
}

async function roomsOfLastVisit(scope: BusinessScope, visit: HomeVisitRow): Promise<readonly string[]> {
  const [before] = await scope.tx
    .select({ id: homeVisits.id })
    .from(homeVisits)
    .where(
      and(
        eq(homeVisits.businessId, scope.businessId),
        eq(homeVisits.propertyId, visit.propertyId),
        eq(homeVisits.landlordId, visit.landlordId),
        eq(homeVisits.status, 'done'),
        ne(homeVisits.id, visit.id),
      ),
    )
    .orderBy(desc(homeVisits.finishedAt))
    .limit(1);
  if (!before) return [...HOME_VISIT_ROOMS, HOME_VISIT_WALK];
  const rooms = (await checksOf(scope, before.id))
    .filter((check) => check.kind === 'room' && check.state !== 'not_here' && check.name !== HOME_VISIT_WALK)
    .map((check) => check.name);
  return rooms.length ? rooms : HOME_VISIT_ROOMS;
}

export async function startHomeVisit(
  scope: BusinessScope,
  input: { visitId: string; partyId: string },
  now: Date = new Date(),
): Promise<void> {
  const visit = await handymanVisit(scope, input.visitId, input.partyId, true);
  if (visit.status !== 'booked') throw new HomeVisitRefused('not_open');
  if (visit.startedAt) return;
  const block = await startBlock(scope, visit, now);
  if (block) throw new HomeVisitRefused(block);
  const by = partyActor(input.partyId);
  const rooms = (await roomsOf(scope, visit)).map((name) => ({ kind: 'room' as const, name }));
  for (const [position, check] of [...rooms, ...HOME_VISIT_SAFETY_CHECKS].entries())
    await addCheck(scope, visit.id, { position, ...check }, by);
  await scope.tx
    .update(homeVisits)
    .set({ startedAt: now })
    .where(and(eq(homeVisits.businessId, scope.businessId), eq(homeVisits.id, visit.id)));
  await appendEvent(scope, {
    type: 'home_visit.started',
    actor: by,
    subjectId: visit.id,
    payload: {},
    idempotencyKey: `home_visit.started:${visit.id}`,
    occurredAt: now,
  });
}

export async function addVisitRoom(
  scope: BusinessScope,
  input: { visitId: string; partyId: string; name: string },
): Promise<void> {
  await underWay(scope, input.visitId, input.partyId);
  const checks = await checksOf(scope, input.visitId);
  const name = input.name.trim();
  if (!name || checks.some((check) => check.name.toLowerCase() === name.toLowerCase()))
    throw new HomeVisitRefused('name_missing');
  await addCheck(
    scope,
    input.visitId,
    { position: Math.max(-1, ...checks.map((check) => check.position)) + 1, kind: 'room', name },
    partyActor(input.partyId),
  );
}

/** Puts a clip on a room: Handy reads it for the handyman to confirm. A new clip replaces the old and its reading. */
export async function attachRoomVideo(
  scope: BusinessScope,
  input: { visitId: string; partyId: string; checkId: string; videoId: string; stillId?: string },
  store: ObjectStore,
): Promise<void> {
  await underWay(scope, input.visitId, input.partyId);
  const check = (await checksOf(scope, input.visitId)).find((row) => row.id === input.checkId);
  if (!check) throw new HomeVisitNotFoundError();
  if (check.kind !== 'room') throw new HomeVisitRefused('video_missing');
  if (check.videoId === input.videoId) return;
  await assertVisitPhotos(scope, input.visitId, [input.videoId], store, 'visit_video');
  if (input.stillId) await assertVisitPhotos(scope, input.visitId, [input.stillId], store);
  await scope.tx
    .update(homeVisitChecks)
    .set({
      videoId: input.videoId,
      draft: null,
      draftConfirmedAt: null,
      ...(input.stillId ? { photoId: input.stillId } : {}),
    })
    .where(and(eq(homeVisitChecks.businessId, scope.businessId), eq(homeVisitChecks.id, check.id)));
  await appendEvent(scope, {
    type: 'home_visit_check.video_added',
    actor: partyActor(input.partyId),
    subjectId: check.id,
    payload: { visitId: input.visitId },
    idempotencyKey: `home_visit_check.video_added:${check.id}:${input.videoId}`,
  });
  await enqueueJob(scope, {
    type: 'home_visit.room_read',
    payload: { checkId: check.id, videoId: input.videoId },
    dedupeKey: `home_visit.room_read:${check.id}:${input.videoId}`,
  });
}

export interface RoomClipToRead {
  /** Whether the business has the upkeep score switched on, so a reading of it is kept. */
  scoring: boolean;
  checkId: string;
  room: string;
  video: { documentId: string; storageKey: string };
  /** Whether someone lives in the home, so the clip can say how it is kept. */
  occupied: boolean;
}

/** The clip still to be read, or null when the visit is over, the clip was replaced or it was read. */
export async function roomClipToRead(
  scope: BusinessScope,
  input: { checkId: string; videoId: string },
): Promise<RoomClipToRead | null> {
  const [check] = await scope.tx
    .select()
    .from(homeVisitChecks)
    .where(and(eq(homeVisitChecks.businessId, scope.businessId), eq(homeVisitChecks.id, input.checkId)));
  if (!check || check.videoId !== input.videoId || check.draft || check.redactedAt) return null;
  const visit = await homeVisitById(scope, check.visitId);
  if (!visit || visit.status === 'done') return null;
  const [video] = await scope.tx
    .select({ id: documents.id, storageKey: documents.storageKey, erasedAt: documents.erasedAt })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, input.videoId)));
  if (!video || video.erasedAt) return null;
  return {
    scoring: await readUpkeepScoreEnabled(scope),
    checkId: check.id,
    room: check.name,
    video: { documentId: video.id, storageKey: video.storageKey },
    occupied: (await livingAt(scope, visit.propertyId)).length > 0,
  };
}

/** Keeps Handy's reading of a room's clip on the check, unless the clip was replaced meanwhile. */
export async function recordRoomDraft(
  scope: BusinessScope,
  input: { checkId: string; draft: RoomDraft },
  by: Actor,
): Promise<boolean> {
  const [check] = await scope.tx
    .select()
    .from(homeVisitChecks)
    .where(and(eq(homeVisitChecks.businessId, scope.businessId), eq(homeVisitChecks.id, input.checkId)))
    .for('update');
  if (!check || check.videoId !== input.draft.videoId || check.draft || check.redactedAt) return false;
  await scope.tx
    .update(homeVisitChecks)
    .set({ draft: input.draft })
    .where(and(eq(homeVisitChecks.businessId, scope.businessId), eq(homeVisitChecks.id, check.id)));
  await appendEvent(scope, {
    type: 'home_visit_check.drafted',
    actor: by,
    subjectId: check.id,
    payload: { visitId: check.visitId, items: input.draft.items.length },
    idempotencyKey: `home_visit_check.drafted:${check.id}:${input.draft.videoId}`,
  });
  return true;
}

const sameItem = (a: { item: string; make: string; model: string }, b: typeof a) =>
  [a.item, a.make, a.model].join('|').toLowerCase() === [b.item, b.make, b.model].join('|').toLowerCase();

/**
 * One tap on a drafted room: the check takes the reading's state and note, and the things the clip
 * showed join the home's inventory unless the file has them, each with the room's photo from the visit, and the
 * places it named fill those the file does not have. A room he has already recorded as fixed
 * stays fixed: a fix is his to record, so only the items and places are filed. Confirming again changes nothing.
 */
export async function confirmRoomDraft(
  scope: BusinessScope,
  input: { visitId: string; partyId: string; checkId: string },
  now: Date,
): Promise<void> {
  const visit = await underWay(scope, input.visitId, input.partyId);
  const check = (await checksOf(scope, input.visitId)).find((row) => row.id === input.checkId);
  if (!check) throw new HomeVisitNotFoundError();
  if (check.draftConfirmedAt) return;
  const draft = check.draft;
  if (!draft || draft.videoId !== check.videoId) throw new HomeVisitRefused('no_draft');
  const fixed = check.state === 'fixed';
  const state = fixed ? check.state! : draft.state;
  const note = fixed ? check.note : draft.note.trim();
  if (state === 'not_here' && !mayBeNotHere(check.kind)) throw new HomeVisitRefused('not_finished');
  if (state === 'needs_work' && !note) throw new HomeVisitRefused('not_finished');
  const by = partyActor(input.partyId);
  const file = await homeFileOf(scope, visit.propertyId);
  const held = file.inventory;
  const added: typeof draft.items = [];
  const landlord = await landlordById(scope, visit.landlordId);
  for (const found of state === 'not_here' || !landlord ? [] : draft.items)
    if (![...held, ...added].some((have) => sameItem(have, found))) {
      await addHomeItem(
        scope,
        {
          ...found,
          photoDocumentId: null,
          visitPhotoId: check.photoId,
          landlordId: visit.landlordId,
          propertyId: visit.propertyId,
          by,
        },
        now,
      );
      added.push(found);
    }
  // What the landlord or Ben already wrote of where a thing is stands: the clip only fills what is missing.
  const placed = new Set(file.places.map((place) => place.kind));
  for (const place of state === 'not_here' ? [] : draft.places)
    if (!placed.has(place.kind)) {
      await setHomePlace(
        scope,
        { ...place, landlordId: visit.landlordId, propertyId: visit.propertyId, by },
        now,
      );
      placed.add(place.kind);
    }
  await scope.tx
    .update(homeVisitChecks)
    .set(fixed ? { draftConfirmedAt: now } : { state, note, fixMinutes: 0, draftConfirmedAt: now })
    .where(and(eq(homeVisitChecks.businessId, scope.businessId), eq(homeVisitChecks.id, check.id)));
  await appendEvent(scope, {
    type: 'home_visit_check.draft_confirmed',
    actor: by,
    subjectId: check.id,
    payload: { visitId: visit.id, items: added.length },
    idempotencyKey: `home_visit_check.draft_confirmed:${check.id}:${draft.videoId}`,
    occurredAt: now,
  });
}

/** The handyman's own score for the tenant's upkeep, for the landlord. A home nobody lives in has none. */
export async function setVisitUpkeep(
  scope: BusinessScope,
  input: { visitId: string; partyId: string; score: number },
  now: Date,
): Promise<void> {
  const visit = await underWay(scope, input.visitId, input.partyId);
  if (!(await readUpkeepScoreEnabled(scope))) throw new HomeVisitRefused('upkeep_off');
  if (!(await livingAt(scope, visit.propertyId)).length) throw new HomeVisitRefused('no_tenant');
  if (visit.upkeepScore === input.score) return;
  await scope.tx
    .update(homeVisits)
    .set({ upkeepScore: input.score })
    .where(and(eq(homeVisits.businessId, scope.businessId), eq(homeVisits.id, visit.id)));
  await appendEvent(scope, {
    type: 'home_visit.upkeep_scored',
    actor: partyActor(input.partyId),
    subjectId: visit.id,
    payload: {},
    idempotencyKey: `home_visit.upkeep_scored:${visit.id}:${now.toISOString()}`,
    occurredAt: now,
  });
}

const photoPrefix = (businessId: string, visitId: string) => `${businessId}/home-visit/${visitId}/`;

/** The photos and clips named belong to this visit and are in the store, each of the kind it is named as. */
async function assertVisitPhotos(
  scope: BusinessScope,
  visitId: string,
  ids: (string | null)[],
  store: ObjectStore,
  kind: 'visit_photo' | 'visit_video' = 'visit_photo',
): Promise<void> {
  const named = [...new Set(ids.filter((id): id is string => id !== null))];
  if (!named.length) return;
  const rows = await scope.tx
    .select()
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), inArray(documents.id, named)));
  const prefix = photoPrefix(scope.businessId, visitId);
  if (rows.length !== named.length) throw new HomeVisitRefused('photo_missing');
  for (const row of rows)
    if (
      row.erasedAt ||
      row.kind !== kind ||
      !row.storageKey.startsWith(prefix) ||
      !(await documentUploaded(store, row))
    )
      throw new HomeVisitRefused(kind === 'visit_video' ? 'video_missing' : 'photo_missing');
}

export async function saveVisitCheck(
  scope: BusinessScope,
  input: { visitId: string; partyId: string; checkId: string } & SaveVisitCheckRequest,
  store: ObjectStore,
): Promise<void> {
  await underWay(scope, input.visitId, input.partyId);
  const checks = await checksOf(scope, input.visitId);
  const check = checks.find((row) => row.id === input.checkId);
  if (!check) throw new HomeVisitNotFoundError();
  if (input.state === 'not_here' && !mayBeNotHere(check.kind)) throw new HomeVisitRefused('not_finished');
  const fixMinutes = input.state === 'fixed' ? input.fixMinutes : 0;
  const others = checks.reduce((sum, row) => sum + (row.id === check.id ? 0 : row.fixMinutes), 0);
  if (others + fixMinutes > HOME_VISIT_FIX_MINUTES) throw new HomeVisitRefused('too_much_fixing');
  await assertVisitPhotos(scope, input.visitId, [input.photoId, input.beforeId, input.afterId], store);
  await scope.tx
    .update(homeVisitChecks)
    .set({
      state: input.state,
      note: input.note.trim(),
      fixMinutes,
      photoId: input.photoId,
      beforeId: input.beforeId,
      afterId: input.afterId,
    })
    .where(and(eq(homeVisitChecks.businessId, scope.businessId), eq(homeVisitChecks.id, check.id)));
  await appendEvent(scope, {
    type: 'home_visit_check.saved',
    actor: partyActor(input.partyId),
    subjectId: check.id,
    payload: { visitId: input.visitId, state: input.state },
    idempotencyKey: `home_visit_check.saved:${check.id}:${randomUUID()}`,
  });
}

/** The score the confirmed rooms' clips suggest; the walk for the file shows no room's upkeep. */
const suggestedUpkeepOf = (checks: CheckRow[]) =>
  suggestedUpkeep(
    checks.map((check) =>
      check.draftConfirmedAt && check.draft && check.name !== HOME_VISIT_WALK ? check.draft.upkeep : null,
    ),
  );

const gapsOf = (checks: CheckRow[]) =>
  inWalkingOrder(checks).flatMap((check) => {
    const needs = visitLineGaps({
      kind: check.kind,
      state: check.state,
      note: check.note,
      fixMinutes: check.fixMinutes,
      // A narrated clip of the room is the room's photo.
      hasPhoto: check.photoId !== null || check.videoId !== null,
      hasBefore: check.beforeId !== null,
      hasAfter: check.afterId !== null,
    });
    return needs.length ? [{ checkId: check.id, name: check.name, needs }] : [];
  });

export async function finishHomeVisit(
  scope: BusinessScope,
  input: { visitId: string; partyId: string },
  now: Date = new Date(),
): Promise<void> {
  const held = await handymanVisit(scope, input.visitId, input.partyId, true);
  if (held.status === 'done') return;
  const visit = await underWay(scope, input.visitId, input.partyId);
  const checks = await checksOf(scope, visit.id);
  if (gapsOf(checks).length) throw new HomeVisitRefused('not_finished');
  const by = partyActor(input.partyId);
  // What the clips suggest stands when he has not set a score himself, in a home someone lives in,
  // and only while the business has the score switched on.
  const scoring = await readUpkeepScoreEnabled(scope);
  const upkeep = !scoring
    ? null
    : (visit.upkeepScore ??
      ((await livingAt(scope, visit.propertyId)).length ? suggestedUpkeepOf(checks) : null));
  if (upkeep !== null && visit.upkeepScore === null)
    await appendEvent(scope, {
      type: 'home_visit.upkeep_scored',
      actor: by,
      subjectId: visit.id,
      payload: {},
      idempotencyKey: `home_visit.upkeep_scored:${visit.id}:suggested`,
      occurredAt: now,
    });
  await scope.tx
    .update(homeVisits)
    .set({
      status: 'done',
      finishedAt: now,
      finishedBy: input.partyId,
      payPence: HOME_VISIT_PAY_PENCE,
      // A let-room line left as "not here" is a room the handyman did not find let on its own.
      letRoomsSeen: checks.some((check) => isLetRoomLine(check.name))
        ? checks.filter((check) => isLetRoomLine(check.name) && check.state !== 'not_here').length
        : null,
      upkeepScore: upkeep,
    })
    .where(and(eq(homeVisits.businessId, scope.businessId), eq(homeVisits.id, visit.id)));
  await appendEvent(scope, {
    type: 'home_visit.finished',
    actor: by,
    subjectId: visit.id,
    payload: { payPence: HOME_VISIT_PAY_PENCE },
    idempotencyKey: `home_visit.finished:${visit.id}`,
    occurredAt: now,
  });
  await enqueueJob(
    scope,
    { type: 'home_visit.report', payload: { visitId: visit.id }, dedupeKey: `home_visit.report:${visit.id}` },
    now,
  );
  for (const check of checks.filter((row) => row.state === 'needs_work'))
    await enqueueJob(
      scope,
      {
        type: 'home_visit.finding',
        payload: { checkId: check.id },
        dedupeKey: `home_visit.finding:${check.id}`,
      },
      now,
    );
  await returnUndoneWishes(scope, { visitId: visit.id, by });
  const landlord = await landlordById(scope, visit.landlordId);
  const homes = landlord ? await homesOf(scope, landlord.partyId) : [];
  if (homes.some((home) => home.propertyId === visit.propertyId))
    await planHomeVisit(scope, {
      landlordId: visit.landlordId,
      propertyId: visit.propertyId,
      dueOn: nextHomeVisitDue(ukDay(now)),
      by,
    });
}

/** The checks' photos as signed links, by document id. */
async function photoLinks(scope: BusinessScope, checks: CheckRow[], store: ObjectStore) {
  const ids = checks.flatMap((check) =>
    [check.photoId, check.beforeId, check.afterId, check.videoId].filter((id) => id !== null),
  );
  const rows = ids.length
    ? await scope.tx
        .select()
        .from(documents)
        .where(and(eq(documents.businessId, scope.businessId), inArray(documents.id, ids)))
    : [];
  const links = new Map<string, string | null>();
  for (const row of rows) links.set(row.id, row.erasedAt ? null : await signDocumentRead(store, row));
  return (id: string | null) => (id ? { documentId: id, url: links.get(id) ?? null } : null);
}

async function homeOf(scope: BusinessScope, propertyId: string) {
  const [home] = await scope.tx
    .select({ address: properties.address, postcode: properties.postcode })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, propertyId)));
  return addressLine(home?.address, home?.postcode ?? null);
}

/** The handyman did a wish the landlord put on this visit, which he has started and not finished. */
export async function doVisitWish(
  scope: BusinessScope,
  input: { visitId: string; partyId: string; issueId: string },
  now: Date = new Date(),
): Promise<void> {
  await underWay(scope, input.visitId, input.partyId);
  await markWishDone(scope, { ...input, now });
}

export async function handymanVisitView(
  scope: BusinessScope,
  input: { visitId: string; partyId: string },
  store: ObjectStore,
  now: Date = new Date(),
): Promise<Omit<HandymanVisitView, 'pay'>> {
  const visit = await handymanVisit(scope, input.visitId, input.partyId);
  const checks = await checksOf(scope, visit.id);
  const photo = await photoLinks(scope, checks, store);
  const living = visit.status === 'done' ? [] : await livingAt(scope, visit.propertyId);
  const scoring = await readUpkeepScoreEnabled(scope);
  return {
    visitId: visit.id,
    address: await homeOf(scope, visit.propertyId),
    day: visit.day!,
    slot: visit.slot!,
    tenants: living.map((tenancy) => greetingFirstName(tenancy.givenName) || tenancy.givenName),
    blocked: visit.status === 'booked' && !visit.startedAt ? await startBlock(scope, visit, now) : null,
    started: visit.startedAt !== null,
    finished: visit.status === 'done',
    fixMinutesUsed: checks.reduce((sum, check) => sum + check.fixMinutes, 0),
    fixMinutesIncluded: HOME_VISIT_FIX_MINUTES,
    checks: inWalkingOrder(checks).map((check) => ({
      checkId: check.id,
      kind: check.kind,
      name: check.name,
      state: check.state,
      note: check.note,
      fixMinutes: check.fixMinutes,
      photo: photo(check.photoId),
      before: photo(check.beforeId),
      after: photo(check.afterId),
      video: photo(check.videoId),
      draft:
        check.draft && !check.draftConfirmedAt && check.draft.videoId === check.videoId ? check.draft : null,
    })),
    upkeep: {
      enabled: scoring,
      score: scoring ? visit.upkeepScore : null,
      suggested: scoring && living.length ? suggestedUpkeepOf(checks) : null,
    },
    missing: visit.status === 'done' ? [] : gapsOf(checks),
    wishes: await visitWishes(scope, visit.id),
  };
}

/** The report a live link opens, or null. */
export async function visitReport(
  scope: BusinessScope,
  token: string,
  store: ObjectStore,
  now: Date = new Date(),
): Promise<VisitReportView | null> {
  const visit = await visitOfReportLink(scope, token, now);
  if (!visit || visit.status !== 'done') return null;
  const checks = await checksOf(scope, visit.id);
  const photo = await photoLinks(scope, checks, store);
  const [business] = await scope.tx
    .select({ name: businesses.tradingName })
    .from(businesses)
    .where(eq(businesses.id, scope.businessId));
  const [next] = await scope.tx
    .select({ dueOn: homeVisits.dueOn, day: homeVisits.day })
    .from(homeVisits)
    .where(
      and(
        eq(homeVisits.businessId, scope.businessId),
        eq(homeVisits.propertyId, visit.propertyId),
        eq(homeVisits.landlordId, visit.landlordId),
        ne(homeVisits.status, 'done'),
      ),
    );
  return {
    business: business!.name,
    address: await homeOf(scope, visit.propertyId),
    visitedOn: ukDay(visit.finishedAt!),
    nextVisitDue: next ? (next.day ?? next.dueOn) : null,
    checks: inWalkingOrder(checks).map((check) => ({
      kind: check.kind,
      name: check.name,
      state: check.state!,
      note: check.note,
      photos: (['photo', 'before', 'after'] as const).flatMap((of) => {
        const url = photo(check[`${of}Id`])?.url;
        return url ? [{ of, url }] : [];
      }),
      video: photo(check.videoId)?.url ?? null,
    })),
    upkeep: (await readUpkeepScoreEnabled(scope)) ? visit.upkeepScore : null,
  };
}

type UploadInput = {
  visitId: string;
  partyId: string;
  contentType: string;
  byteLength: number;
  sha256: string;
};

/** A signed upload for one of the visit's photos, or the stored photo when it is up already. */
export const prepareVisitPhoto = (
  db: Database,
  context: BusinessContext,
  input: UploadInput,
  store: ObjectStore,
): Promise<VisitPhotoUploadResult> => prepareVisitMedia(db, context, input, store, 'photo');

/** The same for a room's clip. */
export const prepareVisitVideo = (
  db: Database,
  context: BusinessContext,
  input: UploadInput,
  store: ObjectStore,
): Promise<VisitPhotoUploadResult> => prepareVisitMedia(db, context, input, store, 'video');

async function prepareVisitMedia(
  db: Database,
  context: BusinessContext,
  input: UploadInput,
  store: ObjectStore,
  media: keyof typeof MEDIA,
): Promise<VisitPhotoUploadResult> {
  const contentType = input.contentType.toLowerCase();
  const spec = MEDIA[media];
  if (!spec.allowed(contentType) || input.byteLength > spec.maxBytes)
    throw new HomeVisitRefused(media === 'video' ? 'video_missing' : 'photo_missing');
  return withBusiness(db, context, async (scope) => {
    const visit = await underWay(scope, input.visitId, input.partyId);
    const storageKey = `${photoPrefix(scope.businessId, visit.id)}${input.sha256}`;
    const [existing] = await scope.tx
      .select({ id: documents.id, durability: documents.durability })
      .from(documents)
      .where(and(eq(documents.businessId, scope.businessId), eq(documents.storageKey, storageKey)));
    if (existing?.durability === 'stored')
      return {
        documentId: existing.id,
        durability: 'stored' as const,
        url: await store.signRead(storageKey),
      };
    const documentId = existing?.id ?? randomUUID();
    if (!existing) {
      const landlord = await landlordById(scope, visit.landlordId);
      await scope.tx.insert(documents).values({
        id: documentId,
        businessId: scope.businessId,
        kind: spec.kind,
        storageKey,
        durability: 'local_only',
        contentHash: input.sha256,
        retentionClass: 'job_record',
        // The photos are of the landlord's home, so the landlord's erasure takes them.
        partyId: landlord!.partyId,
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        actor: partyActor(input.partyId),
        subjectId: documentId,
        payload: { kind: spec.kind },
        idempotencyKey: `document.recorded:${storageKey}`,
      });
    }
    const signed = await store.signUpload({
      storageKey,
      contentType,
      byteLength: input.byteLength,
      sha256: input.sha256,
    });
    return { documentId, uploadUrl: signed.url, headers: signed.headers };
  });
}

/** The clip's bytes are in the store and are the file that was named. */
export const confirmVisitVideo = (
  db: Database,
  context: BusinessContext,
  input: { visitId: string; partyId: string; documentId: string },
  store: ObjectStore,
) => confirmVisitPhoto(db, context, input, store, 'video');

export async function confirmVisitPhoto(
  db: Database,
  context: BusinessContext,
  input: { visitId: string; partyId: string; documentId: string },
  store: ObjectStore,
  media: keyof typeof MEDIA = 'photo',
) {
  if (!isUuid(input.documentId)) throw new HomeVisitNotFoundError();
  const row = await withBusiness(db, context, async (scope) => {
    await underWay(scope, input.visitId, input.partyId);
    const [found] = await scope.tx
      .select()
      .from(documents)
      .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, input.documentId)));
    if (
      found?.kind !== MEDIA[media].kind ||
      !found.storageKey.startsWith(photoPrefix(scope.businessId, input.visitId))
    )
      throw new HomeVisitNotFoundError();
    return found;
  });
  const object = await store.get(row.storageKey);
  if (
    !object ||
    object.bytes.byteLength > MEDIA[media].maxBytes ||
    createHash('sha256').update(object.bytes).digest('hex') !== row.contentHash
  )
    throw new HomeVisitRefused(media === 'video' ? 'video_missing' : 'photo_missing');
  return withBusiness(db, context, async (scope) => {
    let durability = row.durability;
    if (store.durability === 'stored' && durability !== 'stored') {
      const [flipped] = await scope.tx
        .update(documents)
        .set({ durability: 'stored' })
        .where(
          and(
            eq(documents.businessId, scope.businessId),
            eq(documents.id, row.id),
            eq(documents.durability, 'local_only'),
          ),
        )
        .returning({ id: documents.id });
      if (flipped) {
        await appendEvent(scope, {
          type: 'document.stored',
          actor: partyActor(input.partyId),
          subjectId: row.id,
          payload: { durability: 'stored' },
          idempotencyKey: `document.stored:${row.id}`,
        });
      }
      durability = 'stored';
    }
    return {
      documentId: row.id,
      durability,
      url: await signDocumentRead(store, { storageKey: row.storageKey, durability }),
    };
  });
}

/**
 * The repair a finding becomes: a job the landlord asks for at the home, in the handyman's words,
 * opened once. Pricing it is the worker's (`home_visit.finding`).
 */
export async function openFindingRepair(scope: BusinessScope, checkId: string) {
  const [check] = await scope.tx
    .select()
    .from(homeVisitChecks)
    .where(and(eq(homeVisitChecks.businessId, scope.businessId), eq(homeVisitChecks.id, checkId)))
    .for('update');
  if (!check || check.state !== 'needs_work' || check.redactedAt) return null;
  const visit = await homeVisitById(scope, check.visitId);
  const landlord = visit && (await landlordById(scope, visit.landlordId));
  if (!visit || visit.status !== 'done' || !landlord) return null;
  const [party] = await scope.tx
    .select({ erasedAt: parties.erasedAt })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, landlord.partyId)));
  if (!party || party.erasedAt) return null;
  const title = `${check.name}: ${check.note}`.slice(0, 120);
  let jobId = check.repairJobId;
  if (!jobId) {
    const by = partyActor(visit.finishedBy!);
    jobId = await openLandlordRepair(scope, {
      landlordPartyId: landlord.partyId,
      propertyId: visit.propertyId,
      title,
      summary: `Found on a home visit, in the ${check.name.toLowerCase()}: ${check.note}`,
      by,
    });
    await scope.tx
      .update(homeVisitChecks)
      .set({ repairJobId: jobId })
      .where(and(eq(homeVisitChecks.businessId, scope.businessId), eq(homeVisitChecks.id, check.id)));
    await appendEvent(scope, {
      type: 'home_visit_check.repair_opened',
      actor: by,
      subjectId: check.id,
      payload: { visitId: visit.id, jobId },
      idempotencyKey: `home_visit_check.repair_opened:${check.id}`,
      jobId,
    });
  }
  const photos = check.photoId
    ? await scope.tx
        .select({ documentId: documents.id, storageKey: documents.storageKey })
        .from(documents)
        .where(
          and(
            eq(documents.businessId, scope.businessId),
            eq(documents.id, check.photoId),
            isNull(documents.erasedAt),
          ),
        )
    : [];
  return {
    jobId,
    title,
    note: check.note,
    room: check.name,
    handymanPartyId: visit.finishedBy!,
    photos,
    // What was said and shown on the room's clip is part of what the price is worked from.
    clipWords: check.draft && check.draft.videoId === check.videoId ? check.draft.said : null,
  };
}
