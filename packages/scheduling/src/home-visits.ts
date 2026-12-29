/**
 * The days of a home visit. Visits are what the landlord plan's monthly fee pays for: a home on a
 * plan with a month paid for it has one visit waiting for a day or booked; a booked one takes its half day in a handyman's diary through the one resolver. The first
 * visit's day is picked by the landlord or Ben. Later ones are given a day by themselves.
 */
import { randomUUID } from 'node:crypto';
import {
  partyActor,
  systemActor,
  type Actor,
  type HomeVisitRefusal,
  type HomeVisitSlot,
} from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import {
  HOME_VISIT_DAYS_OFFERED,
  HOME_VISIT_FIRST_DAYS_AHEAD,
  homeVisitMinutes,
  HOME_VISIT_PLAN_AHEAD_DAYS,
} from '@handy-os/domain';
import { and, asc, desc, eq, isNotNull, isNull, lte, sql, type SQLWrapper } from 'drizzle-orm';
import { lockDiary } from './diary-lock';
import { distanceMiles } from './distance';
import { capacityOverDays, heldHomeVisits } from './resolver';
import { addDays, ukDay, weekdayOf } from './uk-time';
import { vettedHandymen } from './vetting';

const { homeVisits, landlords, parties, properties } = schema;

export class HomeVisitRefused extends Error {
  constructor(readonly refusal: HomeVisitRefusal) {
    super(`the visit was not changed: ${refusal}`);
    this.name = 'HomeVisitRefused';
  }
}

export class HomeVisitNotFoundError extends Error {
  constructor() {
    super('no such home visit');
    this.name = 'HomeVisitNotFoundError';
  }
}

export type HomeVisitRow = typeof homeVisits.$inferSelect;

const visitIs = (scope: BusinessScope, visitId: string) =>
  and(eq(homeVisits.businessId, scope.businessId), eq(homeVisits.id, visitId));

export async function homeVisitById(scope: BusinessScope, visitId: string): Promise<HomeVisitRow | null> {
  const [row] = await scope.tx.select().from(homeVisits).where(visitIs(scope, visitId));
  return row ?? null;
}

/** The visit, held until the transaction ends. */
export async function lockHomeVisit(scope: BusinessScope, visitId: string): Promise<HomeVisitRow> {
  const [row] = await scope.tx.select().from(homeVisits).where(visitIs(scope, visitId)).for('update');
  if (!row) throw new HomeVisitNotFoundError();
  return row;
}

/** A property still held by that landlord's party: as its manager, or as owner where nobody manages it. */
const heldBy = sql`coalesce(${properties.managingPartyId}, ${properties.ownerPartyId}) = ${landlords.partyId}`;

export async function planHomeVisit(
  scope: BusinessScope,
  input: { landlordId: string; propertyId: string; dueOn: string; by: Actor },
): Promise<string | null> {
  const visitId = randomUUID();
  const [planned] = await scope.tx
    .insert(homeVisits)
    .values({
      id: visitId,
      businessId: scope.businessId,
      landlordId: input.landlordId,
      propertyId: input.propertyId,
      status: 'planned',
      dueOn: input.dueOn,
    })
    .onConflictDoNothing()
    .returning({ id: homeVisits.id });
  if (!planned) return null;
  await appendEvent(scope, {
    type: 'home_visit.planned',
    actor: input.by,
    subjectId: visitId,
    payload: { landlordId: input.landlordId, propertyId: input.propertyId, dueOn: input.dueOn },
    idempotencyKey: `home_visit.planned:${visitId}`,
  });
  return visitId;
}

/**
 * Whether the landlord's plan pays for visits to this home: it is on their active plan and a month of
 * it has been paid, and the plan includes visits (a manager's plan without them books none). A visit already booked goes ahead whatever this says.
 */
const paidFor = (businessId: SQLWrapper | string, landlordId: SQLWrapper, propertyId: SQLWrapper) =>
  sql`exists (select 1 from landlord_plan_homes h join landlord_plans lp on lp.business_id = h.business_id and lp.id = h.plan_id join landlord_charges c on c.business_id = lp.business_id and c.plan_id = lp.id where h.business_id = ${businessId} and h.property_id = ${propertyId} and h.removed_at is null and lp.landlord_id = ${landlordId} and lp.status = 'active' and lp.visits and c.status = 'paid' and h.property_id = any(c.homes))`;

export async function homeVisitPaidFor(
  scope: BusinessScope,
  visit: Pick<HomeVisitRow, 'id'>,
): Promise<boolean> {
  const [row] = await scope.tx
    .select({ id: homeVisits.id })
    .from(homeVisits)
    .where(
      and(
        visitIs(scope, visit.id),
        paidFor(homeVisits.businessId, homeVisits.landlordId, homeVisits.propertyId),
      ),
    );
  return row !== undefined;
}

/** Give every home on a paid plan that has no visit waiting one that is due now: a home's first visit. */
export async function planHomeVisits(
  scope: BusinessScope,
  by: Actor,
  now: Date = new Date(),
): Promise<number> {
  const homes = await scope.tx
    .select({ landlordId: landlords.id, propertyId: properties.id })
    .from(landlords)
    .innerJoin(parties, and(eq(parties.businessId, landlords.businessId), eq(parties.id, landlords.partyId)))
    .innerJoin(properties, and(eq(properties.businessId, landlords.businessId), heldBy))
    .where(
      and(
        eq(landlords.businessId, scope.businessId),
        isNull(parties.erasedAt),
        paidFor(landlords.businessId, landlords.id, properties.id),
        sql`not exists (select 1 from ${homeVisits} where ${homeVisits.businessId} = ${properties.businessId} and ${homeVisits.propertyId} = ${properties.id} and ${homeVisits.status} <> 'done')`,
      ),
    )
    .orderBy(asc(properties.createdAt), asc(properties.id));
  let planned = 0;
  for (const home of homes) if (await planHomeVisit(scope, { ...home, dueOn: ukDay(now), by })) planned++;
  return planned;
}

export interface HomeVisitDay {
  day: string;
  slot: HomeVisitSlot;
  contractorPartyId: string;
}

/**
 * The vetted handymen who could make a home's visit: its place inside the radius they work from, the
 * one who made the visit before first, then the nearest.
 */
async function visitors(scope: BusinessScope, propertyId: string, now: Date): Promise<string[]> {
  const [home] = await scope.tx
    .select({ latitude: properties.latitude, longitude: properties.longitude })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, propertyId)));
  if (!home) return [];
  const [last] = await scope.tx
    .select({ by: homeVisits.finishedBy })
    .from(homeVisits)
    .where(
      and(
        eq(homeVisits.businessId, scope.businessId),
        eq(homeVisits.propertyId, propertyId),
        eq(homeVisits.status, 'done'),
      ),
    )
    .orderBy(desc(homeVisits.finishedAt))
    .limit(1);
  const place =
    home.latitude === null || home.longitude === null
      ? null
      : { latitude: home.latitude, longitude: home.longitude };
  return (await vettedHandymen(scope, now))
    .flatMap((man) => {
      if (!place) return [{ partyId: man.partyId, miles: 0 }];
      if (man.baseLatitude === null || man.baseLongitude === null) return [];
      const miles = distanceMiles({ latitude: man.baseLatitude, longitude: man.baseLongitude }, place);
      return miles <= man.radiusMiles ? [{ partyId: man.partyId, miles }] : [];
    })
    .sort(
      (a, b) =>
        Number(b.partyId === last?.by) - Number(a.partyId === last?.by) ||
        a.miles - b.miles ||
        a.partyId.localeCompare(b.partyId),
    )
    .map((man) => man.partyId);
}

/** The first and last day a visit can be given, counted from today. */
function bookingWindow(now: Date): { first: string; last: string } {
  const first = addDays(ukDay(now), HOME_VISIT_FIRST_DAYS_AHEAD);
  return { first, last: addDays(first, HOME_VISIT_DAYS_OFFERED - 1) };
}

/** The diary time a visit to this home holds: longer where rooms are let on their own. */
async function visitMinutes(scope: BusinessScope, propertyId: string): Promise<number> {
  const [home] = await scope.tx
    .select({ letRooms: properties.letRooms })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, propertyId)));
  return homeVisitMinutes(home?.letRooms ?? null);
}

/** Each weekday half the visit could be booked, with who would make it. */
export async function homeVisitDays(
  scope: BusinessScope,
  visit: Pick<HomeVisitRow, 'id' | 'propertyId' | 'startedAt' | 'status'>,
  now: Date = new Date(),
): Promise<HomeVisitDay[]> {
  if (visit.status === 'done' || visit.startedAt) return [];
  const { first } = bookingWindow(now);
  const offered = new Map<string, HomeVisitDay>();
  const minutes = await visitMinutes(scope, visit.propertyId);
  for (const contractorPartyId of await visitors(scope, visit.propertyId, now)) {
    const capacities = await capacityOverDays(
      scope,
      { contractorPartyId, from: first, days: HOME_VISIT_DAYS_OFFERED, ignoreHomeVisitId: visit.id },
      now,
    );
    for (const capacity of capacities) {
      for (const slot of ['am', 'pm'] as const)
        if (capacity.freeMinutes[slot] >= minutes && !offered.has(`${capacity.day}:${slot}`))
          offered.set(`${capacity.day}:${slot}`, { day: capacity.day, slot, contractorPartyId });
    }
  }
  return [...offered.values()].sort((a, b) => a.day.localeCompare(b.day) || a.slot.localeCompare(b.slot));
}

/** Each tenant told of the booked day is told it is off. */
async function callOff(scope: BusinessScope, visit: HomeVisitRow, now: Date): Promise<void> {
  if (visit.status !== 'booked') return;
  for (const notice of visit.notices)
    await enqueueJob(
      scope,
      {
        type: 'home_visit.called_off',
        payload: {
          visitId: visit.id,
          tenancyId: notice.tenancyId,
          day: visit.day!,
          bookingNo: visit.bookingNo,
        },
        dedupeKey: `home_visit.called_off:${visit.id}:${visit.bookingNo}:${notice.tenancyId}`,
      },
      now,
    );
}

/**
 * Every diary a visit may fall through to is locked up front in id order, the one order a booking transfer and
 * the growth save take two, so a visit never holds a higher diary while it waits for a lower one. The
 * preference order of the visitors, which picks who gets the day, is untouched.
 */
async function lockDiaries(scope: BusinessScope, partyIds: readonly string[]): Promise<void> {
  for (const partyId of [...new Set(partyIds)].sort()) await lockDiary(scope, partyId);
}

/** Give the visit a day, or move it to another. The tenants and the landlord are then told afresh. */
export async function bookHomeVisit(
  scope: BusinessScope,
  input: { visitId: string; day: string; slot: HomeVisitSlot; by: Actor },
  now: Date = new Date(),
): Promise<void> {
  const visit = await lockHomeVisit(scope, input.visitId);
  if (visit.status === 'done' || visit.startedAt) throw new HomeVisitRefused('not_open');
  if (visit.status === 'booked' && visit.day === input.day && visit.slot === input.slot) return;
  const { first, last } = bookingWindow(now);
  if (input.day < first || input.day > last) throw new HomeVisitRefused('day_taken');
  const minutes = await visitMinutes(scope, visit.propertyId);
  let contractorPartyId: string | null = null;
  const candidates = await visitors(scope, visit.propertyId, now);
  await lockDiaries(scope, candidates);
  for (const candidate of candidates) {
    const [capacity] = await capacityOverDays(
      scope,
      { contractorPartyId: candidate, from: input.day, days: 1, ignoreHomeVisitId: visit.id },
      now,
    );
    if (capacity!.freeMinutes[input.slot] >= minutes) {
      contractorPartyId = candidate;
      break;
    }
  }
  if (!contractorPartyId) throw new HomeVisitRefused('day_taken');
  await callOff(scope, visit, now);
  const bookingNo = visit.bookingNo + 1;
  await scope.tx
    .update(homeVisits)
    .set({
      status: 'booked',
      day: input.day,
      slot: input.slot,
      contractorPartyId,
      bookedBy: input.by,
      bookedAt: now,
      bookingNo,
      notices: [],
      landlordToldAt: null,
    })
    .where(visitIs(scope, visit.id));
  await appendEvent(scope, {
    type: 'home_visit.booked',
    actor: input.by,
    subjectId: visit.id,
    payload: { contractorPartyId, day: input.day, slot: input.slot, bookingNo },
    idempotencyKey: `home_visit.booked:${visit.id}:${bookingNo}`,
    occurredAt: now,
  });
}

/** Takes the tenant's score off a visit when they are erased: an evaluation of a person is theirs to have removed. */
export async function clearVisitUpkeep(
  scope: BusinessScope,
  input: { visitId: string; by: Actor },
  now: Date,
): Promise<boolean> {
  const [cleared] = await scope.tx
    .update(homeVisits)
    .set({ upkeepScore: null })
    .where(
      and(
        eq(homeVisits.businessId, scope.businessId),
        eq(homeVisits.id, input.visitId),
        isNotNull(homeVisits.upkeepScore),
      ),
    )
    .returning({ id: homeVisits.id });
  if (!cleared) return false;
  await appendEvent(scope, {
    type: 'home_visit.upkeep_cleared',
    actor: input.by,
    subjectId: input.visitId,
    payload: {},
    idempotencyKey: `home_visit.upkeep_cleared:${input.visitId}`,
    occurredAt: now,
  });
  return true;
}

/** Take a booked visit out of the diary: it waits for a day again. */
export async function unbookHomeVisit(
  scope: BusinessScope,
  input: { visitId: string; by: Actor },
  now: Date = new Date(),
): Promise<void> {
  const visit = await lockHomeVisit(scope, input.visitId);
  if (visit.status === 'planned') return;
  if (visit.status === 'done' || visit.startedAt) throw new HomeVisitRefused('not_open');
  await callOff(scope, visit, now);
  await scope.tx
    .update(homeVisits)
    .set({
      status: 'planned',
      day: null,
      slot: null,
      contractorPartyId: null,
      bookedBy: null,
      bookedAt: null,
      notices: [],
      landlordToldAt: null,
    })
    .where(visitIs(scope, visit.id));
  await appendEvent(scope, {
    type: 'home_visit.unbooked',
    actor: input.by,
    subjectId: visit.id,
    payload: { bookingNo: visit.bookingNo },
    idempotencyKey: `home_visit.unbooked:${visit.id}:${visit.bookingNo}`,
    occurredAt: now,
  });
}

/** A handyman who cannot make the visit hands its day back. */
export async function cannotMakeHomeVisit(
  scope: BusinessScope,
  input: { visitId: string; contractorPartyId: string },
  now: Date = new Date(),
): Promise<void> {
  const visit = await lockHomeVisit(scope, input.visitId);
  if (visit.contractorPartyId !== input.contractorPartyId) throw new HomeVisitNotFoundError();
  await unbookHomeVisit(scope, { visitId: visit.id, by: partyActor(input.contractorPartyId) }, now);
}

const PLANNER = systemActor('home_visit_planner');

/**
 * Give a later visit its day once it falls due soon: the first open one from the day it is due. Only
 * a visit never booked: one whose day was taken back is picked again by a person.
 */
export async function bookDueHomeVisits(scope: BusinessScope, now: Date = new Date()): Promise<number> {
  const due = await scope.tx
    .select()
    .from(homeVisits)
    .where(
      and(
        eq(homeVisits.businessId, scope.businessId),
        eq(homeVisits.status, 'planned'),
        eq(homeVisits.bookingNo, 0),
        paidFor(homeVisits.businessId, homeVisits.landlordId, homeVisits.propertyId),
        lte(homeVisits.dueOn, addDays(ukDay(now), HOME_VISIT_PLAN_AHEAD_DAYS)),
        // Nobody is visited for a landlord who has been erased.
        sql`exists (select 1 from landlords l join parties p on p.business_id = l.business_id and p.id = l.party_id where l.business_id = ${homeVisits.businessId} and l.id = ${homeVisits.landlordId} and p.erased_at is null)`,
        sql`exists (select 1 from home_visits earlier where earlier.business_id = ${homeVisits.businessId} and earlier.property_id = ${homeVisits.propertyId} and earlier.landlord_id = ${homeVisits.landlordId} and earlier.status = 'done')`,
      ),
    )
    .orderBy(asc(homeVisits.dueOn), asc(homeVisits.id));
  // Locks taken for one visit stay held for the next, so the whole batch's diaries are taken in one order first.
  const everyone: string[] = [];
  for (const visit of due) everyone.push(...(await visitors(scope, visit.propertyId, now)));
  await lockDiaries(scope, everyone);
  let booked = 0;
  for (const visit of due) {
    const days = await homeVisitDays(scope, visit, now);
    const day = days.find((offer) => offer.day >= visit.dueOn);
    if (!day) continue;
    await bookHomeVisit(scope, { visitId: visit.id, day: day.day, slot: day.slot, by: PLANNER }, now);
    booked++;
  }
  return booked;
}

/** The booked visits that would be left on a day a diary change shuts, read as `workOnClosingDays` reads work. */
export async function homeVisitsOnClosingDays(
  scope: BusinessScope,
  input: {
    contractorPartyId: string;
    from: string;
    days: readonly string[];
    weekdays: readonly number[];
    keepOpen?: readonly string[];
  },
): Promise<string[]> {
  const keepOpen = new Set(input.keepOpen ?? []);
  return (await heldHomeVisits(scope, input.contractorPartyId))
    .filter(
      ({ day }) =>
        day >= input.from &&
        (input.days.includes(day) || (input.weekdays.includes(weekdayOf(day)) && !keepOpen.has(day))),
    )
    .map((visit) => visit.visitId);
}
