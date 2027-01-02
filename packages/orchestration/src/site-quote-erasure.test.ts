/**
 * A quote made on site for a customer who has been erased (HAO-2144 engineering call): the form writes
 * nothing when opened, so one opened before the erasure still finds the customer gone when it is sent,
 * and no job, note or card is made for them. An embedded Postgres; everyone is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { eraseParty } from '@handy-os/compliance';
import { recordImportedBooking } from '@handy-os/scheduling';
import { assignLead } from './assignments';
import { setHandycamEnabled } from './settings';
import { sendSiteQuote } from './site-quote';
import { addTestJob, markTestJobScheduled } from './testing';

const TEST = systemActor('test');
const NOW = new Date('2026-10-07T08:30:00Z');

let t: TestDatabase;
let business: SeededBusiness;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await withBusiness(t.db, business, (scope) => setHandycamEnabled(scope, true, TEST));
});
afterAll(async () => {
  await t.close();
});

describe('New quote for an erased customer', () => {
  it('refuses the submit and makes no job, note or card', async () => {
    const handyman = business.parties.contractor;
    const from = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: [],
      postcode: 'NG1 2BB',
      title: 'Fix a tap',
    });
    await withBusiness(t.db, business, async (scope) => {
      await recordImportedBooking(
        scope,
        { jobId: from, contractorPartyId: handyman, days: ['2026-10-07'], slot: 'pm', minutes: 5, by: TEST },
        NOW,
      );
      await assignLead(scope, { jobId: from, contractorPartyId: handyman, by: TEST }, NOW);
      await markTestJobScheduled(scope, from);
    });
    const count = async (table: string) =>
      Number(
        (await t.admin<{ n: string }>(`select count(*) as n from ${table} where business_id = $1`, [business.businessId]))[0]?.n,
      );
    // The form is open now; nothing has been written.
    const jobsBefore = await count('jobs');

    const erased = await eraseParty(
      t.db,
      business,
      { partyId: business.parties.customer, verifiedBy: 'call_back', by: partyActor(business.parties.operator), now: NOW },
      { files: { put: async () => {}, delete: async () => {} } },
    );
    expect(erased.outcome).toBe('erased');

    await expect(
      sendSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman, description: 'Fix the tap' }, NOW),
    ).rejects.toThrow(/not_found/);
    expect(await count('jobs')).toBe(jobsBefore);
    expect(await count('site_quotes')).toBe(0);
  });
});
