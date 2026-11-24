/**
 * The free extra a handyman's quotes carry (the founder, 24 Nov 2026): he chooses one line of Handy's
 * list once, and it comes first in the list his quote is sent from. Invented handymen only.
 */
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_FREE_EXTRAS,
  handymanFreeExtra,
  PicksRefusal,
  setFreeExtras,
  setHandymanFreeExtra,
} from './picks';
import { addTestHandyman } from './testing';

const NOW = new Date('2026-11-24T10:00:00Z');
const BY = systemActor('free-extra-test');
const LIST = [...DEFAULT_FREE_EXTRAS];

let t: TestDatabase;
let first: SeededBusiness;
let second: SeededBusiness;
let ravi = '';
let other = '';

beforeAll(async () => {
  t = await createTestDatabase();
  ({ first, second } = await seedTestBusinesses(t.db));
  ravi = await addTestHandyman(t.db, first, { skills: ['plumbing'], now: NOW });
  other = await addTestHandyman(t.db, first, { skills: ['plumbing'], now: NOW });
}, 300_000);
afterAll(() => t?.close());

const read = (partyId: string, business = first) =>
  withBusiness(t.db, business, (scope) => handymanFreeExtra(scope, partyId));
const choose = (partyId: string, extra: string, now = NOW, business = first) =>
  withBusiness(t.db, business, (scope) => setHandymanFreeExtra(scope, { partyId, extra, by: BY }, now));
const events = (partyId: string) =>
  withBusiness(t.db, first, (scope) =>
    scope.tx
      .select({ payload: schema.events.payload })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.type, 'contractor.free_extra_set'),
          eq(schema.events.partyId, partyId),
        ),
      ),
  );

describe("a handyman's free extra", () => {
  it("is Handy's list in its own order, with nothing chosen, until he chooses", async () => {
    expect(await read(ravi)).toEqual({ extras: LIST, chosen: null });
  });

  it('puts the line he chose first, as the list words it, and records that he chose', async () => {
    const saved = await choose(ravi, `  ${LIST[2]!.toUpperCase()} `);
    expect(saved).toEqual({ extras: [LIST[2], LIST[0], LIST[1]], chosen: LIST[2] });
    expect(await read(ravi)).toEqual(saved);
    // Ids and state only: which line it is stays on his profile.
    expect(await events(ravi)).toEqual([{ payload: { partyId: ravi, chosen: true } }]);
    // Another handyman's list is untouched.
    expect(await read(other)).toEqual({ extras: LIST, chosen: null });
  });

  it('changes nothing and records nothing when he chooses the same line again', async () => {
    await choose(ravi, LIST[2]!, new Date(NOW.getTime() + 60_000));
    expect(await events(ravi)).toHaveLength(1);
  });

  it('refuses a line that is not on the list', async () => {
    await expect(choose(ravi, 'Paint the whole house')).rejects.toMatchObject({
      name: 'PicksRefusal',
      refusal: 'extra_not_listed',
    });
    expect((await read(ravi)).chosen).toBe(LIST[2]);
  });

  it('cannot be set from another business: he has no profile there, and his own is as it was', async () => {
    const refusal = await choose(ravi, LIST[0]!, NOW, second).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(PicksRefusal);
    expect((refusal as PicksRefusal).refusal).toBe('not_eligible');
    expect((await read(ravi)).chosen).toBe(LIST[2]);
    expect(await read(ravi, second)).toEqual({ extras: LIST, chosen: null });
  });

  it('reads as not chosen once his line has left the list, and as chosen again if it comes back', async () => {
    await withBusiness(t.db, first, (scope) => setFreeExtras(scope, ['Oil the hinges', LIST[0]], BY));
    expect(await read(ravi)).toEqual({ extras: ['Oil the hinges', LIST[0]], chosen: null });
    await withBusiness(t.db, first, (scope) => setFreeExtras(scope, [LIST[0], LIST[2]], BY));
    expect(await read(ravi)).toEqual({ extras: [LIST[2], LIST[0]], chosen: LIST[2] });
  });
});
