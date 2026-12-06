/**
 * A let home's file: where the stopcock, meters, fuse box, boiler and alarms are, and an inventory of
 * what is in the home. This is the one place either is written. The landlord and Ben write it; the
 * desk, the job sheet and both of their pages read it through `homeFileOf`.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  HOME_PLACE_KINDS,
  type Actor,
  type AddItemRequest,
  type HomeFileView,
  type SetPlaceRequest,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { homesOf, landlordById, LandlordNotFoundError, liveTenanciesOf } from '@handy-os/identity';
import { and, asc, eq, isNull } from 'drizzle-orm';

const { homeItems, homePlaces } = schema;

async function requireHome(scope: BusinessScope, landlordId: string, propertyId: string) {
  const landlord = await landlordById(scope, landlordId);
  if (!landlord) throw new LandlordNotFoundError();
  if (!(await homesOf(scope, landlord.partyId)).some((home) => home.propertyId === propertyId))
    throw new LandlordNotFoundError();
}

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
  if (held && held.location === input.where && held.note === input.note) return;
  const placeId = held?.id ?? randomUUID();
  if (held)
    await scope.tx
      .update(homePlaces)
      .set({ location: input.where, note: input.note, updatedBy: input.by, updatedAt: now })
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

export async function addHomeItem(
  scope: BusinessScope,
  input: AddItemRequest & { landlordId: string; propertyId: string; by: Actor },
  now: Date,
): Promise<string> {
  await requireHome(scope, input.landlordId, input.propertyId);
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

/** What is on file for a home: places in the order the page lists them, items oldest first. */
export async function homeFileOf(scope: BusinessScope, propertyId: string): Promise<HomeFileView> {
  const places = await scope.tx
    .select()
    .from(homePlaces)
    .where(and(eq(homePlaces.businessId, scope.businessId), eq(homePlaces.propertyId, propertyId)));
  const items = await scope.tx
    .select()
    .from(homeItems)
    .where(
      and(
        eq(homeItems.businessId, scope.businessId),
        eq(homeItems.propertyId, propertyId),
        isNull(homeItems.removedAt),
      ),
    )
    .orderBy(asc(homeItems.createdAt), asc(homeItems.id));
  return {
    places: places
      .toSorted((a, b) => kindOrder(a.kind) - kindOrder(b.kind))
      .map((place) => ({
        kind: place.kind,
        where: place.location,
        note: place.note,
        updatedAt: place.updatedAt.toISOString(),
      })),
    inventory: items.map((item) => ({
      itemId: item.id,
      item: item.item,
      make: item.make,
      model: item.model,
      year: item.year,
    })),
  };
}

/**
 * The files of the homes a person rents or manages, for the desk to answer from. `label` is the
 * first line of the address, and only where there is more than one home to tell apart.
 */
export async function homeFilesOfPerson(scope: BusinessScope, partyId: string) {
  const rented = await liveTenanciesOf(scope, partyId);
  const managed = await homesOf(scope, partyId);
  const homes = new Map<string, unknown>();
  for (const home of [...rented, ...managed]) homes.set(home.propertyId, home.address);
  const out: { label: string | null; file: HomeFileView }[] = [];
  for (const [propertyId, address] of homes) {
    const line1 = (address as { line1?: unknown } | null)?.line1;
    out.push({
      label: homes.size > 1 && typeof line1 === 'string' ? line1 : null,
      file: await homeFileOf(scope, propertyId),
    });
  }
  return out;
}
