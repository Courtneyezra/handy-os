/**
 * What the 8am brief says of who can take work (asked for on 30 Nov 2026): that no handyman is
 * approved and insured today, or whose insurance runs out within 30 days. And, since a usual week
 * stops selling when nobody has confirmed it in 14 days (the founder's ask for live availability),
 * whose usual days are closed for that. Invented handymen only.
 */
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deskBrief } from './views/brief';

/** Tuesday 6 October 2026, 08:30 in the UK. */
const NOW = new Date('2026-10-06T07:30:00Z');
const BY = systemActor('brief-cover-test');

let t: TestDatabase;
let business: SeededBusiness;
let reset: () => Promise<void>;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  reset = await snapshotTestDatabase(t);
}, 300_000);
beforeEach(() => reset());
afterAll(() => t?.close());

const vet = (partyId: string, insuredUntil: string | null) =>
  withBusiness(t.db, business, (scope) =>
    vetHandyman(scope, { partyId, approved: insuredUntil !== null, insuredUntil, by: BY }, NOW),
  );

/** The brief's lines after the four it always has: greeting, what needs him, overnight and today. */
const cover = async () =>
  (
    await withBusiness(t.db, business, (scope) => deskBrief(scope, NOW, business.parties.operator))
  ).lines.slice(4);

describe("the brief's lines on who can take work", () => {
  it('says nothing while every vetted handyman has more than 30 days of insurance left', async () => {
    // The seeded handyman is insured to October 2027.
    expect(await cover()).toEqual([]);
  });

  it('names whose insurance runs out within 30 days, soonest first', async () => {
    for (const [displayName, insuredUntil] of [
      ['Ravi Sample', '2026-11-05'],
      ['Dee Sample', '2026-11-06'],
      ['Cal Sample', '2026-10-07'],
      ['Bea Sample', '2026-10-06'],
      ['Gone Sample', '2026-10-05'],
    ] as const)
      await vet(
        await addTestHandyman(t.db, business, { skills: ['plumbing'], now: NOW, displayName }),
        insuredUntil,
      );
    expect(await cover()).toEqual([
      'Insurance runs out within 30 days: Bea Sample today, Cal Sample tomorrow and Ravi Sample on 5 November.',
    ]);
  });

  it('says that no handyman can take work when none is approved and insured today', async () => {
    await vet(business.parties.contractor, null);
    expect(await cover()).toEqual(['No handyman can take work: none is approved and insured today.']);
  });

  it('names the vetted handymen whose usual days nobody has confirmed in 14 days', async () => {
    for (const [displayName, confirmed] of [
      ['Zed Sample', '2026-09-16T09:00:00Z'],
      ['Amy Sample', '2026-09-01T09:00:00Z'],
      ['Cal Sample', '2026-09-30T09:00:00Z'],
    ] as const)
      await vet(
        await addTestHandyman(t.db, business, {
          skills: ['plumbing'],
          now: new Date(confirmed),
          displayName,
        }),
        '2027-10-01',
      );
    expect(await cover()).toEqual([
      'Usual days not confirmed in the last 14 days, so closed to customers: Amy Sample and Zed Sample.',
    ]);
  });
});
