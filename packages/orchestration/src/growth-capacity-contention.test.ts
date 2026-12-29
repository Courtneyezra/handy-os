/**
 * Intent: HAO-1300's captain-chosen "require room when the draft is saved". A booking or a blocked date
 * that is still uncommitted when the weekly run starts to save holds the draft back until it commits,
 * and the draft is then judged against the diary as it stands: a last opening taken in that gap means
 * nothing is saved. A real PostgreSQL, since PGlite has one connection and cannot make two sessions wait.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor, type GrowthDrafter, type PageDraftFields } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { setOffers } from '@handy-os/quoting';
import { addDays, blockDate, recordImportedBooking, setStandingDay, ukDay } from '@handy-os/scheduling';
import { readGrowth, runGrowthWeek, setGrowthDrafting } from './index';
import { addTestJob } from './testing';

const MONDAY = new Date('2026-12-14T07:00:00Z');
const by = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await realPostgres('growth_capacity');
  seeded = await seedTestBusinesses(t.db);
}, 300_000);
afterAll(async () => t?.close());

const drafter: GrowthDrafter = {
  draftPage: async (brief): Promise<PageDraftFields> => ({
    pageKind: 'trade_city',
    trade: brief.trade,
    city: brief.city,
    suburb: null,
    title: `${brief.trade} repairs in ${brief.city}`,
    metaDescription: 'Tidy repairs by a vetted handyman, quoted for the job and covered by {guarantee}.',
    intro: `We put right ${brief.trade} faults in ${brief.city} homes, with the right parts for the job.`,
    benefits: ['A vetted handyman', 'A tidy finish', 'Covered by {guarantee}'],
    sections: [{ heading: 'How a visit goes', body: 'We look, fix and clear up before we leave.' }],
    faq: [
      { q: 'Do you bring parts?', a: 'Yes, for the job you have.' },
      { q: 'How is a price given?', a: 'Each job is quoted for its own work.' },
      { q: 'Who does the work?', a: 'A handyman we have vetted.' },
    ],
  }),
  draftOffer: async () => null,
};

/** A diary with one open day, the first Wednesday, and growth drafting on. Returns that day. */
async function oneOpenDay(business: SeededBusinesses['first']): Promise<string> {
  const open = addDays(ukDay(MONDAY), 2);
  await withBusiness(t.db, business, async (scope) => {
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        {
          partyId: business.parties.contractor,
          dayOfWeek,
          startTime: '09:00',
          endTime: '18:00',
          isActive: true,
          by: partyActor(business.parties.owner),
        },
        MONDAY,
      );
    await setOffers(scope, { offers: [] }, by);
    await setGrowthDrafting(scope, true, partyActor(business.parties.owner), MONDAY);
    for (let n = 0; n < 28; n++) {
      const day = addDays(ukDay(MONDAY), n);
      if (day !== open) await blockDate(scope, { day, by }, MONDAY);
    }
  });
  const { room } = await withBusiness(t.db, business, (scope) => readGrowth(scope, MONDAY));
  expect(room.some((row) => row.freeDays > 0)).toBe(true);
  return open;
}

/**
 * Runs `capacityWrite` in a transaction left open, starts the week's run, waits until the run's
 * write is waiting on that transaction, then lets the transaction commit.
 */
async function runWhileUncommitted(
  business: SeededBusinesses['first'],
  capacityWrite: (scope: BusinessScope) => Promise<void>,
) {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => (release = resolve));
  let written!: () => void;
  const ready = new Promise<void>((resolve) => (written = resolve));
  const writer = withBusiness(t.db, business, async (scope) => {
    await capacityWrite(scope);
    written();
    await hold;
  });
  await Promise.race([ready, writer]);
  let asked = 0;
  const week = runGrowthWeek(t.db, business, {
    now: MONDAY,
    runOn: ukDay(MONDAY),
    drafter: {
      ...drafter,
      draftPage: async (brief) => {
        asked += 1;
        return drafter.draftPage(brief);
      },
    },
  });
  try {
    await expect
      .poll(async () => {
        const [row] = await t.admin<{ waiting: number }>(
          'select count(*)::integer waiting from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0',
        );
        return row!.waiting;
      })
      .toBeGreaterThan(0);
  } finally {
    release();
    await writer;
  }
  return { report: await week, asked };
}

const waitingDrafts = async (business: SeededBusinesses['first']) =>
  (
    await t.admin<{ n: number }>(
      `select count(*)::int as n from growth_drafts where business_id = $1 and state = 'waiting'`,
      [business.businessId],
    )
  )[0]!.n;

describe('a draft is saved only for room that stands when it is saved', () => {
  it('saves nothing when the last open day is blocked while the run waits to save', async () => {
    const business = seeded.first;
    const open = await oneOpenDay(business);
    // The seed's own draft already waits; the run must add none.
    const before = await waitingDrafts(business);
    const { report, asked } = await runWhileUncommitted(business, async (scope) => {
      await blockDate(scope, { day: open, by }, MONDAY);
    });
    expect(asked).toBe(1);
    expect(report.drafted).toEqual([]);
    expect(report.skipped.join(' ')).toMatch(/page: no longer eligible when the words came back/);
    expect(await waitingDrafts(business)).toBe(before);
  });

  it('saves nothing when the last open day is booked while the run waits to save', async () => {
    const business = seeded.second;
    const open = await oneOpenDay(business);
    // The seed's own draft already waits; the run must add none.
    const before = await waitingDrafts(business);
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: ['plumbing'],
    });
    const { report, asked } = await runWhileUncommitted(business, async (scope) => {
      await recordImportedBooking(
        scope,
        {
          jobId,
          contractorPartyId: business.parties.contractor,
          days: [open],
          slot: 'full_day',
          minutes: 480,
          by,
        },
        MONDAY,
      );
    });
    expect(asked).toBe(1);
    expect(report.drafted).toEqual([]);
    expect(report.skipped.join(' ')).toMatch(/page: no longer eligible when the words came back/);
    expect(await waitingDrafts(business)).toBe(before);
  });
});
