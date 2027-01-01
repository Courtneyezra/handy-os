/**
 * What a handyman sees of a quote he made on site (the accepted plan's part new-quote, acceptance 1
 * and 4): only his own, its work in Handy's words and where it stands, and no price. An embedded
 * Postgres; everyone is invented.
 */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SiteQuoteView, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { assignLead, openSiteQuote, setHandycamEnabled, vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob, markTestJobScheduled } from '@handy-os/orchestration/testing';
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
      offer: 'none',
      offerEndsAt: null,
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

describe('where the job really stands once the customer has paid', () => {
  // Review finding 5 (HAO-2144): no screen says offered, posted or taken unless the record does.
  const OPENED = new Date('2026-10-07T09:00:00Z');
  const at = (minutes: number) => new Date(OPENED.getTime() + minutes * 60_000);
  let quoter = '';
  let rival = '';
  let paid = '';
  let claimId = '';

  beforeAll(async () => {
    const { first } = seeded;
    const by = systemActor('test');
    quoter = first.parties.contractor;
    rival = await addTestHandyman(t.db, first, {
      skills: ['plumbing'],
      now: NOW,
      displayName: 'Rival Handyman',
    });
    await withBusiness(t.db, first, (scope) =>
      vetHandyman(scope, { partyId: rival, approved: true, insuredUntil: '2027-11-01', by }, NOW),
    );
    const from = await addTestJob(t.db, first, {
      customerPartyId: first.parties.customer,
      skills: [],
      postcode: 'NG1 5EE',
      title: 'Fix a tap',
    });
    paid = await addTestJob(t.db, first, {
      customerPartyId: first.parties.customer,
      skills: [],
      postcode: 'NG1 5EE',
      title: 'Quote made on site',
    });
    await withBusiness(t.db, first, async (scope) => {
      const siteQuoteId = randomUUID();
      await scope.tx.insert(schema.siteQuotes).values({
        id: siteQuoteId,
        businessId: scope.businessId,
        jobId: paid,
        fromJobId: from,
        byPartyId: quoter,
        status: 'sent',
        owner: 'first_offer',
      });
      await appendEvent(scope, {
        type: 'site_quote.opened',
        actor: by,
        subjectId: siteQuoteId,
        payload: { jobId: paid, fromJobId: from },
        idempotencyKey: `view-test:site_quote:${siteQuoteId}`,
        jobId: paid,
      });
      claimId = randomUUID();
      await scope.tx.insert(schema.jobClaims).values({
        id: claimId,
        businessId: scope.businessId,
        jobId: paid,
        status: 'open',
        day: '2026-10-09',
        slot: 'am',
        minutes: 60,
        openedAt: OPENED,
      });
      await appendEvent(scope, {
        type: 'job_claim.opened',
        actor: by,
        subjectId: claimId,
        payload: { jobId: paid, urgent: false, status: 'open' },
        idempotencyKey: `view-test:job_claim:${claimId}`,
      });
    });
  }, 120_000);

  const seen = (partyId: string, now: Date) =>
    withBusiness(t.db, seeded.first, (scope) => handymanSiteQuote(scope, partyId, paid, now));

  it('says offered to him, with the end of his 30 minutes, while the job is open and the window stands', async () => {
    expect(await seen(quoter, at(5))).toMatchObject({
      offer: 'offered_to_you',
      offerEndsAt: at(30).toISOString(),
    });
  });

  it('says it is on the Feed once the 30 minutes are up and it is still open', async () => {
    expect(await seen(quoter, at(31))).toMatchObject({ offer: 'posted', offerEndsAt: null });
  });

  it('says it is no longer on offer once the job is given to someone, and whose it is', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobClaims)
        .set({ status: 'cancelled' })
        .where(eq(schema.jobClaims.id, claimId));
      await appendEvent(scope, {
        type: 'job_claim.changed',
        actor: systemActor('test'),
        subjectId: claimId,
        payload: { status: 'cancelled', contractorPartyId: null, bookingId: null, barsUntil: null },
        idempotencyKey: `view-test:job_claim:cancelled:${claimId}`,
      });
      await assignLead(scope, { jobId: paid, contractorPartyId: rival, by: systemActor('test') }, at(6));
    });
    expect(await seen(quoter, at(7))).toMatchObject({ offer: 'taken', offerEndsAt: null });
  });
});
