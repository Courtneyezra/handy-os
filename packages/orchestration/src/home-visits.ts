/**
 * A home visit on site: the handyman starts it, walks the home room by room, does small fixes with a
 * photo before and after, and finishes only once nothing on the checklist is missing. Finishing
 * plans the next visit and queues the landlord's report and a price for anything that needs more.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  greetingFirstName,
  isUuid,
  partyActor,
  type Actor,
  type HandymanVisitView,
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
  HOME_VISIT_SAFETY_CHECKS,
  mayBeNotHere,
  nextHomeVisitDue,
  noticeInTime,
  visitLineGaps,
} from '@handy-os/domain';
import { addressLine, homesOf, landlordById } from '@handy-os/identity';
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

const {
  documents,
  homeVisitChecks,
  homeVisits,
  jobs,
  objectives,
  parties,
  properties,
  tenancies,
  businesses,
} = schema;

type CheckRow = typeof homeVisitChecks.$inferSelect;

const PHOTO_TYPE = /^image\/(jpeg|png|webp)$/;
const PHOTO_BYTES = 8 * 1024 * 1024;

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
  if (!before) return HOME_VISIT_ROOMS;
  const rooms = (await checksOf(scope, before.id))
    .filter((check) => check.kind === 'room' && check.state !== 'not_here')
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

const photoPrefix = (businessId: string, visitId: string) => `${businessId}/home-visit/${visitId}/`;

/** The photos named belong to this visit and are in the store. */
async function assertVisitPhotos(
  scope: BusinessScope,
  visitId: string,
  ids: (string | null)[],
  store: ObjectStore,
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
    if (row.erasedAt || !row.storageKey.startsWith(prefix) || !(await documentUploaded(store, row)))
      throw new HomeVisitRefused('photo_missing');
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

const gapsOf = (checks: CheckRow[]) =>
  inWalkingOrder(checks).flatMap((check) => {
    const needs = visitLineGaps({
      kind: check.kind,
      state: check.state,
      note: check.note,
      fixMinutes: check.fixMinutes,
      hasPhoto: check.photoId !== null,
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
  await scope.tx
    .update(homeVisits)
    .set({ status: 'done', finishedAt: now, finishedBy: input.partyId, payPence: HOME_VISIT_PAY_PENCE })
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
    [check.photoId, check.beforeId, check.afterId].filter((id) => id !== null),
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
    })),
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
    })),
  };
}

/** A signed upload for one of the visit's photos, or the stored photo when it is up already. */
export async function prepareVisitPhoto(
  db: Database,
  context: BusinessContext,
  input: { visitId: string; partyId: string; contentType: string; byteLength: number; sha256: string },
  store: ObjectStore,
): Promise<VisitPhotoUploadResult> {
  const contentType = input.contentType.toLowerCase();
  if (!PHOTO_TYPE.test(contentType) || input.byteLength > PHOTO_BYTES)
    throw new HomeVisitRefused('photo_missing');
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
        kind: 'visit_photo',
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
        payload: { kind: 'visit_photo' },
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

/** The photo's bytes are in the store and are the file that was named. */
export async function confirmVisitPhoto(
  db: Database,
  context: BusinessContext,
  input: { visitId: string; partyId: string; documentId: string },
  store: ObjectStore,
) {
  if (!isUuid(input.documentId)) throw new HomeVisitNotFoundError();
  const row = await withBusiness(db, context, async (scope) => {
    await underWay(scope, input.visitId, input.partyId);
    const [found] = await scope.tx
      .select()
      .from(documents)
      .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, input.documentId)));
    if (!found?.storageKey.startsWith(photoPrefix(scope.businessId, input.visitId)))
      throw new HomeVisitNotFoundError();
    return found;
  });
  const object = await store.get(row.storageKey);
  if (
    !object ||
    object.bytes.byteLength > PHOTO_BYTES ||
    createHash('sha256').update(object.bytes).digest('hex') !== row.contentHash
  )
    throw new HomeVisitRefused('photo_missing');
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
    const objectiveId = randomUUID();
    await scope.tx.insert(objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title,
      propertyId: visit.propertyId,
      requestedByPartyId: landlord.partyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: by,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `objective.created:${objectiveId}`,
      partyId: landlord.partyId,
    });
    jobId = randomUUID();
    await scope.tx.insert(jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      customerPartyId: landlord.partyId,
      propertyId: visit.propertyId,
      scope: { summary: `Found on a home visit, in the ${check.name.toLowerCase()}: ${check.note}` },
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: by,
      subjectId: jobId,
      payload: { objectiveId, stage: 'enquiry' },
      idempotencyKey: `job.created:${jobId}`,
      jobId,
      partyId: landlord.partyId,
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
  return { jobId, title, note: check.note, room: check.name, handymanPartyId: visit.finishedBy!, photos };
}
