/**
 * Quotes made on site as the handyman's and Ben's screens read them (the accepted plan's part
 * new-quote, acceptance 1 and 4): the customers he can quote for, Ben's cards with the typed note, and
 * the manual-quote card, which offers no price for a job that names gas or asbestos. An embedded
 * Postgres; everyone is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { assignLead, sendSiteQuote, setHandycamEnabled } from '@handy-os/orchestration';
import { addTestJob, markTestJobScheduled } from '@handy-os/orchestration/testing';
import { recordImportedBooking } from '@handy-os/scheduling';
import { exceptionsQueue } from './views/desk';
import { handymanHandycam } from './views/handycam';
import { manualQuoteStart } from './views/manual-quote';

const TEST = systemActor('test');
/** Wednesday 7 October 2026, 09:30 in the UK. */
const NOW = new Date('2026-10-07T08:30:00Z');

let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, (scope) => setHandycamEnabled(scope, true, TEST));
});
afterAll(async () => {
  await t.close();
});

/** A job of his at the customer's home on `day`, booked and scheduled: the one New quote names. */
async function booked(postcode: string, day: string, scheduled = true) {
  const { first } = seeded;
  const jobId = await addTestJob(t.db, first, {
    customerPartyId: first.parties.customer,
    skills: [],
    postcode,
    title: 'Fix a tap',
  });
  await withBusiness(t.db, first, async (scope) => {
    await recordImportedBooking(
      scope,
      { jobId, contractorPartyId: first.parties.contractor, days: [day], slot: 'pm', minutes: 60, by: TEST },
      NOW,
    );
    await assignLead(scope, { jobId, contractorPartyId: first.parties.contractor, by: TEST }, NOW);
    if (scheduled) await markTestJobScheduled(scope, jobId);
  });
  return jobId;
}

const send = async (fromJobId: string, description: string) =>
  sendSiteQuote(
    t.db,
    seeded.first,
    { fromJobId, byPartyId: seeded.first.parties.contractor, description },
    NOW,
  );

describe('whose quote he may make', () => {
  // Review finding 2 (HAO-2144): the list he sees and the write that makes a quote read one policy.
  it('lists the customer of a booked job and refuses, as unlisted, one whose job is not booked yet', async () => {
    const { first } = seeded;
    await booked('NG1 2BB', '2026-10-07');
    const unbooked = await booked('NG1 9QQ', '2026-10-08', false);
    const view = await withBusiness(t.db, first, (scope) =>
      handymanHandycam(scope, first.parties.contractor, NOW),
    );
    expect(view.customers.map((customer) => customer.address)).toEqual([
      '2 Test Street, Nottingham, NG1 2BB',
    ]);
    await expect(send(unbooked, 'Fix the door')).rejects.toThrow(/not_found/);
  });
});

describe('Ben reads the handyman’s note', () => {
  // HAO-2144: Ben cannot price or read a quote made on site without the note he was given.
  it.each([
    [
      'Price it card',
      'Please replace the leaking bathroom tap cartridge',
      'site_quote_unpriced',
      'NG1 3DD',
      '2026-10-13',
    ],
    [
      'no-price review card',
      'Please fit a new gas hob and move the gas pipe',
      'site_quote_gas',
      'NG1 3CC',
      '2026-10-12',
    ],
  ])('shows the typed note on the %s', async (_card, words, reason, postcode, day) => {
    const made = await send(await booked(postcode, day), words);
    const queue = await withBusiness(t.db, seeded.first, (scope) => exceptionsQueue(scope, NOW));
    const card = queue.items.find((item) => item.kind === 'held' && item.job?.jobId === made.jobId);
    expect(card).toMatchObject({ reason, siteNote: words });
  });
});

describe('the manual-quote card for a quote made on site', () => {
  // HAO-2144 and K6: the card must say a regulated job cannot be priced, as the price writer does.
  it.each([
    ['eligible work', 'Please replace the leaking bathroom tap cartridge', 'NG1 4AA', '2026-10-09', true],
    ['gas work', 'Please fit a new gas hob and move the gas pipe', 'NG1 4BB', '2026-10-10', false],
    ['asbestos', 'Take down the artex ceiling, it may contain asbestos', 'NG1 4CC', '2026-10-11', false],
  ])('reports %s as priceable: %s', async (_kind, words, postcode, day, priceable) => {
    const made = await send(await booked(postcode, day), words);
    const start = await withBusiness(t.db, seeded.first, (scope) =>
      manualQuoteStart(scope, made.jobId, false),
    );
    expect(start?.available).toBe(priceable);
  });
});
