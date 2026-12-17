/**
 * A booked job's parts list by merchant, as each reader gets it. The intent is the approved plan for
 * ordering materials (part 1): the handyman's job page, his day and his claimed Feed job say which
 * branch to call at and what to ask for, with quantities and item numbers, and never a cost, price or
 * margin; Ben's job page alone adds cost, allowance and gap. Read through the API's own views, over the
 * seeded Screwfix list (one tap cartridge at 8.99, item 0000001), with an invented branch and people.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FeedPicksView, JobSheet, SuggestedDayView } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadPrincipal } from '@handy-os/identity';
import { feedPicksOf } from '@handy-os/orchestration';
import { handymanDay } from './views/day';
import { jobSheet } from './views/sheet';

/** Tuesday 6 October 2026, the evening before the booked Wednesday morning. */
const NOW = new Date('2026-10-06T17:00:00Z');

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t?.close());

/** A cost, price or margin never travels in the handyman's words. */
const COST_WORDS = /cost|price|margin|allowance|gap|899|8\.99/i;

const asLead = <T>(work: (scope: Parameters<Parameters<typeof withBusiness>[2]>[0]) => Promise<T>) =>
  withBusiness(t.db, business, work);

describe("a booked job's parts list", () => {
  it("is on the lead's job page by merchant, with the branch, the item and its number, and no cost", async () => {
    const sheet = await asLead(async (scope) => {
      const principal = (await loadPrincipal(scope, business.parties.contractor))!;
      return JobSheet.parse(await jobSheet(scope, principal, business.jobId, NOW));
    });
    expect(sheet.parts).toEqual([
      {
        merchant: 'screwfix',
        merchantName: 'Screwfix',
        day: '2026-10-07',
        branch: { name: 'Test Trade Counter', postcode: 'NG1 1AA', opensAt: '07:00' },
        items: [{ name: 'Tap cartridge 35mm', quantity: 1, itemNumber: '0000001' }],
      },
    ]);
    expect(JSON.stringify(sheet.parts)).not.toMatch(COST_WORDS);
    expect(sheet.desk).toBeUndefined();
  });

  it("is on the handyman's day at his stop, with no cost", async () => {
    const day = await asLead(async (scope) =>
      SuggestedDayView.parse(await handymanDay(scope, business.parties.contractor, NOW)),
    );
    const stop = day.stops.find((s) => s.jobId === business.jobId);
    expect(stop?.parts?.map((p) => [p.merchantName, p.branch?.name, p.items[0]?.itemNumber])).toEqual([
      ['Screwfix', 'Test Trade Counter', '0000001'],
    ]);
    expect(JSON.stringify(stop?.parts)).not.toMatch(COST_WORDS);
  });

  it('shows Ben the cost before VAT beside what the quote allowed, and the gap', async () => {
    const sheet = await asLead(async (scope) => {
      const principal = (await loadPrincipal(scope, business.parties.operator))!;
      return JobSheet.parse(await jobSheet(scope, principal, business.jobId, NOW));
    });
    expect(sheet.parts).toBeUndefined();
    expect(
      sheet.desk?.supplierOrders?.orders.map((o) => [
        o.merchantName,
        o.costPence,
        o.allowancePence,
        o.gapPence,
      ]),
    ).toEqual([['Screwfix', 899, 899, 0]]);
  });

  it('is on his claimed Feed job as the parts and nothing of cost', async () => {
    const picks = await asLead(async (scope) => {
      const view = await feedPicksOf(
        scope,
        { jobId: business.jobId },
        { partyId: business.parties.contractor, plays: true },
        NOW,
      );
      return view && FeedPicksView.parse(view);
    });
    expect(picks?.yourClaim?.parts?.[0]?.items).toEqual([
      { name: 'Tap cartridge 35mm', quantity: 1, itemNumber: '0000001' },
    ]);
    expect(JSON.stringify(picks?.yourClaim?.parts)).not.toMatch(COST_WORDS);
  });
});
