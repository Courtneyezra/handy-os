/**
 * A paid job quoted on site when the day its customer picked falls in another handyman's diary (the
 * accepted plan's part new-quote, acceptance 5): under `first_offer` the job is not booked to that
 * handyman but goes up for claim, the quoting handyman first; under `as_usual` it is booked to him as any
 * paid day is. The path is the price page's own: the day is held, a checkout is paid, and the payment
 * books or opens the job. Invented handymen and jobs on a throwaway database.
 */
import { randomUUID } from 'node:crypto';
import { systemActor, type SiteQuoteOwner } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openCheckout, paymentTermsOf } from '@handy-os/money';
import { REPAIR_LINES } from '@handy-os/money/testing';
import { overrideInstantPrice } from '@handy-os/quoting';
import { draftTestQuote } from '@handy-os/quoting/testing';
import { loadJobBooking } from '@handy-os/scheduling';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  attachClaimCheckout,
  claimJob,
  instantBookingPaid,
  leadOf,
  startInstantBooking,
  vetHandyman,
} from './picks';
import { addTestHandyman, addTestJob, milesNorth, TEST_CENTRE } from './testing';

/** Monday 9 November 2026, 09:00 in the UK. */
const NOW = new Date('2026-11-09T09:00:00Z');
/** One working day for each job, so no job's booking takes the day another's picks. */
const DAYS = ['2026-11-12', '2026-11-13', '2026-11-16', '2026-11-17', '2026-11-18'];
let used = 0;
const BY = systemActor('site-quote-booking-test');
const MINUTE = 60_000;
const JOB_AT = milesNorth(6);

let t: TestDatabase;
let business: SeededBusiness;
const people = { quoter: '', nearer: '' };
const inBusiness = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  // The job is at the nearer handyman's base, so his diary holds the day the customer picks.
  for (const [key, base, name] of [
    ['quoter', TEST_CENTRE, 'Quoting Handyman'],
    ['nearer', JOB_AT, 'Nearer Handyman'],
  ] as const) {
    const partyId = await addTestHandyman(t.db, business, {
      skills: ['carpentry'],
      base,
      radiusMiles: 20,
      now: NOW,
      displayName: name,
    });
    await inBusiness((scope) =>
      vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
    );
    people[key] = partyId;
  }
}, 300_000);
afterAll(() => t?.close());

/** A quoted-on-site job whose customer picks a morning and pays: the job the payment acts on. */
async function paidSiteJob(owner: SiteQuoteOwner, at = JOB_AT): Promise<string> {
  const day = DAYS[used++]!;
  const fromJobId = await addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: ['carpentry'],
    location: at,
    postcode: 'NG5 2AB',
  });
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: ['carpentry'],
    location: at,
    postcode: 'NG5 2AB',
  });
  const quote = await inBusiness((scope) =>
    draftTestQuote(scope, jobId, [{ title: 'Hang a door', category: 'carpentry', pricePence: 9_000 }], NOW),
  );
  await inBusiness(async (scope) => {
    await overrideInstantPrice(scope, { jobId, instant: true, by: BY }, NOW);
    const siteQuoteId = randomUUID();
    await scope.tx.insert(schema.siteQuotes).values({
      id: siteQuoteId,
      businessId: scope.businessId,
      jobId,
      fromJobId,
      byPartyId: people.quoter,
      status: 'sent',
      owner,
    });
    await appendEvent(scope, {
      type: 'site_quote.opened',
      actor: BY,
      subjectId: siteQuoteId,
      payload: { jobId, fromJobId },
      idempotencyKey: `site-quote-booking-test:site_quote:${siteQuoteId}`,
      jobId,
    });
  });
  const checkoutId = await inBusiness(async (scope) => {
    const { claimId } = await startInstantBooking(
      scope,
      { jobId, day, slot: 'am', by: BY, holdMinutes: 60, quoteVersionId: quote.versionId },
      NOW,
    );
    const { checkout } = await openCheckout(
      scope,
      {
        jobId,
        quoteVersionId: quote.versionId,
        lines: REPAIR_LINES,
        bookingId: null,
        paymentOption: 'pay_in_full',
        expiresAt: new Date(NOW.getTime() + 3_600_000),
        terms: paymentTermsOf(30, 5),
        by: BY,
      },
      NOW,
    );
    await attachClaimCheckout(scope, { claimId, checkoutId: checkout.id, by: BY }, NOW);
    return checkout.id;
  });
  await inBusiness((scope) => instantBookingPaid(scope, { jobId, checkoutId }, NOW));
  return jobId;
}
const claimStatus = async (jobId: string) =>
  (await t.admin<{ status: string }>('select status from job_claims where job_id = $1', [jobId]))[0]?.status;
const leadNow = (jobId: string) => inBusiness((scope) => leadOf(scope, jobId));
const claim = (jobId: string, partyId: string, at: Date) =>
  inBusiness((scope) => claimJob(scope, { jobId, contractorPartyId: partyId }, at));

describe('first_offer when the paid day falls in another handyman’s diary', () => {
  it('opens the job for claim and books nobody, though his diary held the day', async () => {
    const jobId = await paidSiteJob('first_offer');
    expect(await claimStatus(jobId)).toBe('open');
    expect(await leadNow(jobId)).toBeNull();
  });

  it('lets the quoting handyman take it first, and the other only once his 30 minutes are up', async () => {
    const early = await paidSiteJob('first_offer');
    await expect(claim(early, people.nearer, new Date(NOW.getTime() + 5 * MINUTE))).rejects.toMatchObject({
      refusal: 'not_eligible',
    });
    await claim(early, people.quoter, new Date(NOW.getTime() + 5 * MINUTE));
    expect(await leadNow(early)).toBe(people.quoter);

    const late = await paidSiteJob('first_offer');
    await claim(late, people.nearer, new Date(NOW.getTime() + 31 * MINUTE));
    expect(await leadNow(late)).toBe(people.nearer);
    expect((await inBusiness((scope) => loadJobBooking(scope, late)))?.contractorPartyId).toBe(people.nearer);
  });
});

describe('first_offer when the paid day falls in the quoting handyman’s own diary', () => {
  // Review finding 4 (HAO-2144): his diary holding the day is no reason to assign him the job unasked.
  it('offers it to him and assigns nobody, and the other handyman takes it once his 30 minutes are up', async () => {
    const jobId = await paidSiteJob('first_offer', TEST_CENTRE);
    expect(await claimStatus(jobId)).toBe('open');
    expect(await leadNow(jobId)).toBeNull();
    await expect(claim(jobId, people.nearer, new Date(NOW.getTime() + 5 * MINUTE))).rejects.toMatchObject({
      refusal: 'not_eligible',
    });
    await claim(jobId, people.nearer, new Date(NOW.getTime() + 31 * MINUTE));
    expect(await leadNow(jobId)).toBe(people.nearer);
  });
});

describe('as_usual', () => {
  it('books the paid day to the handyman whose diary holds it, as for any paid job', async () => {
    const jobId = await paidSiteJob('as_usual');
    expect(await leadNow(jobId)).toBe(people.nearer);
    expect(await claimStatus(jobId)).not.toBe('open');
  });
});
