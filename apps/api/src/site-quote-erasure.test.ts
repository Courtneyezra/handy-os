/**
 * A quote made on site for a customer whose data has been erased (HAO-2144 engineering call): the form
 * writes nothing when opened, so one opened before the erasure still finds the customer erased when it is
 * sent, and no job, note or card is made for them. An embedded Postgres; everyone is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { recordImportedBooking } from '@handy-os/scheduling';
import { assignLead, sendSiteQuote, setHandycamEnabled } from '@handy-os/orchestration';
import { addTestJob, markTestJobScheduled } from '@handy-os/orchestration/testing';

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
        (
          await t.admin<{ n: string }>(`select count(*) as n from ${table} where business_id = $1`, [
            business.businessId,
          ])
        )[0]?.n,
      );
    // The form is open now; nothing has been written.
    const jobsBefore = await count('jobs');
    const quotesBefore = await count('site_quotes');

    // Erasure itself refuses a customer with work in hand, so the flag it sets is written directly: the
    // submit must stand on the customer's own record, not on the booking it was listed from.
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx
        .update(schema.parties)
        .set({ erasedAt: NOW })
        .where(
          and(
            eq(schema.parties.businessId, scope.businessId),
            eq(schema.parties.id, business.parties.customer),
          ),
        );
      await appendEvent(scope, {
        type: 'party.erased',
        actor: TEST,
        subjectId: business.parties.customer,
        payload: { reason: 'erasure' },
        idempotencyKey: `party.erased:${business.parties.customer}`,
        partyId: business.parties.customer,
      });
    });

    await expect(
      sendSiteQuote(
        t.db,
        business,
        { fromJobId: from, byPartyId: handyman, description: 'Fix the tap' },
        NOW,
      ),
    ).rejects.toThrow(/not_found/);
    expect(await count('jobs')).toBe(jobsBefore);
    expect(await count('site_quotes')).toBe(quotesBefore);
  });
});
