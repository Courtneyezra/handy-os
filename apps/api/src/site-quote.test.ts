/**
 * What a handyman sees of a quote he made on site (the accepted plan's part new-quote, acceptance 1
 * and 4): only his own, its work in Handy's words and where it stands, and no price. An embedded
 * Postgres; everyone is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SiteQuoteView, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { assignLead, openSiteQuote, setHandycamEnabled } from '@handy-os/orchestration';
import { addTestJob, markTestJobScheduled } from '@handy-os/orchestration/testing';
import { recordImportedBooking } from '@handy-os/scheduling';
import { handymanHandycam } from './views/handycam';
import { handymanSiteQuote } from './views/site-quote';

const TEST = systemActor('test');
/** Wednesday 7 October 2026, 09:30 in the UK. */
const NOW = new Date('2026-10-07T08:30:00Z');

let t: TestDatabase;
let seeded: SeededBusinesses;
let jobId: string;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  const { first } = seeded;
  await withBusiness(t.db, first, (scope) => setHandycamEnabled(scope, true, TEST));
  const from = await addTestJob(t.db, first, {
    customerPartyId: first.parties.customer,
    skills: [],
    postcode: 'NG1 2BB',
    title: 'Fix a tap',
  });
  await withBusiness(t.db, first, async (scope) => {
    await recordImportedBooking(
      scope,
      {
        jobId: from,
        contractorPartyId: first.parties.contractor,
        days: ['2026-10-07'],
        slot: 'pm',
        minutes: 60,
        by: TEST,
      },
      NOW,
    );
    await assignLead(scope, { jobId: from, contractorPartyId: first.parties.contractor, by: TEST }, NOW);
    await markTestJobScheduled(scope, from);
  });
  jobId = (await openSiteQuote(t.db, first, { fromJobId: from, byPartyId: first.parties.contractor }, NOW))
    .jobId;
});
afterAll(async () => {
  await t.close();
});

const read = (partyId: string) =>
  withBusiness(t.db, seeded.first, (scope) => handymanSiteQuote(scope, partyId, jobId, NOW));

describe('the handyman’s view of a quote he made on site', () => {
  it('names the customer and their home, says it is waiting for his film and carries no price', async () => {
    const view = SiteQuoteView.parse(await read(seeded.first.parties.contractor));
    expect(view).toMatchObject({
      jobId,
      status: 'filming',
      address: '2 Test Street, Nottingham, NG1 2BB',
      work: [],
    });
    expect(JSON.stringify(view)).not.toMatch(/pence|price|pay|£/i);
  });

  it('is his alone: nobody else is shown it', async () => {
    expect(await read(seeded.first.parties.customer)).toBeNull();
  });
});

describe('whose quote he may make', () => {
  // Review finding 2 (HAO-2144): the list he sees and the write that opens a quote read one policy.
  it('lists the customer of a booked job and refuses, as unlisted, one whose job is not booked yet', async () => {
    const { first } = seeded;
    const unbooked = await addTestJob(t.db, first, {
      customerPartyId: first.parties.customer,
      skills: [],
      postcode: 'NG1 9QQ',
      title: 'Not yet scheduled',
    });
    await withBusiness(t.db, first, async (scope) => {
      await recordImportedBooking(
        scope,
        {
          jobId: unbooked,
          contractorPartyId: first.parties.contractor,
          days: ['2026-10-08'],
          slot: 'am',
          minutes: 60,
          by: TEST,
        },
        NOW,
      );
      await assignLead(
        scope,
        { jobId: unbooked, contractorPartyId: first.parties.contractor, by: TEST },
        NOW,
      );
    });
    const view = await withBusiness(t.db, first, (scope) =>
      handymanHandycam(scope, first.parties.contractor, NOW),
    );
    expect(view.customers.map((customer) => customer.address)).toEqual([
      '2 Test Street, Nottingham, NG1 2BB',
    ]);
    await expect(
      openSiteQuote(t.db, first, { fromJobId: unbooked, byPartyId: first.parties.contractor }, NOW),
    ).rejects.toThrow(/not_found/);
  });
});
