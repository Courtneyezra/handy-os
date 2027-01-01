/**
 * Who is offered a paid job that a handyman quoted on site (the captain's answer to `job_owner`, plan
 * HAO-2059 part new-quote, acceptance 5): `first_offer` puts it to the quoting handyman alone for 30
 * minutes from when it first goes up for claim, and then to every handyman who fits it, as for any paid
 * job; `as_usual` offers it to everyone at once. Invented people only.
 */
import { randomUUID } from 'node:crypto';
import { SITE_QUOTE_FIRST_OFFER_MINUTES, systemActor, type SiteQuoteOwner } from '@handy-os/contracts';
import { appendEvent, queueSchema, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { choosePicksAlerts, claimJob, holdsOrMayTake, vetHandyman } from './picks';
import { addTestHandyman, addTestJob } from './testing';
import { firstOfferHolder } from './site-quote';

const NOW = new Date('2026-11-23T10:00:00Z');
const MONDAY = '2026-11-30';
const BY = systemActor('site-quote-first-offer-test');
const MINUTE = 60_000;

let t: TestDatabase;
let business: SeededBusiness;
let other = '';
let quotes = '';
const quoter = () => quotes;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  for (const [name, who] of [
    ['quotes', 'Quoting Handyman'],
    ['other', 'Other Handyman'],
  ] as const) {
    const partyId = await addTestHandyman(t.db, business, {
      skills: ['plumbing'],
      now: NOW,
      displayName: who,
    });
    await withBusiness(t.db, business, (scope) =>
      vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
    );
    if (name === 'quotes') quotes = partyId;
    else other = partyId;
  }
}, 300_000);
afterAll(() => t?.close());

/** A paid quote-on-site job that went up for claim at NOW, owned as given. */
async function paidSiteJob(owner: SiteQuoteOwner): Promise<string> {
  const fromJobId = await addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: ['plumbing'],
  });
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: ['plumbing'],
  });
  await withBusiness(t.db, business, async (scope) => {
    const siteQuoteId = randomUUID();
    await scope.tx.insert(schema.siteQuotes).values({
      id: siteQuoteId,
      businessId: scope.businessId,
      jobId,
      fromJobId,
      byPartyId: quoter(),
      status: 'sent',
      owner,
    });
    await appendEvent(scope, {
      type: 'site_quote.opened',
      actor: BY,
      subjectId: siteQuoteId,
      payload: { jobId, fromJobId },
      idempotencyKey: `site-quote-first-offer-test:site_quote:${siteQuoteId}`,
      jobId,
    });
    const claimId = randomUUID();
    await scope.tx.insert(schema.jobClaims).values({
      id: claimId,
      businessId: scope.businessId,
      jobId,
      status: 'open',
      day: MONDAY,
      slot: 'am',
      minutes: 60,
      openedAt: NOW,
    });
    await appendEvent(scope, {
      type: 'job_claim.opened',
      actor: BY,
      subjectId: claimId,
      payload: { jobId, urgent: false, status: 'open' },
      idempotencyKey: `site-quote-first-offer-test:job_claim:${claimId}`,
    });
  });
  return jobId;
}
/** The claim `paidSiteJob` opened, as the alert names it. */
const claimOf = async (jobId: string) =>
  (await t.admin<{ id: string }>('select id from job_claims where job_id = $1', [jobId]))[0]!.id;
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);
const may = (jobId: string, partyId: string, now: Date) =>
  withBusiness(t.db, business, (scope) => holdsOrMayTake(scope, jobId, partyId, now));
const claim = (jobId: string, contractorPartyId: string, now: Date) =>
  withBusiness(t.db, business, (scope) => claimJob(scope, { jobId, contractorPartyId }, now));

describe('first_offer', () => {
  it('holds the paid job for the quoting handyman alone for the first 30 minutes', async () => {
    const jobId = await paidSiteJob('first_offer');
    const mid = at(SITE_QUOTE_FIRST_OFFER_MINUTES - 1);
    expect(await may(jobId, quoter(), mid)).toBe(true);
    expect(await may(jobId, other, mid)).toBe(false);
    await expect(claim(jobId, other, mid)).rejects.toMatchObject({ refusal: 'not_eligible' });
    await claim(jobId, quoter(), mid);
    const [booked] = await t.admin<{ contractor_party_id: string }>(
      'select contractor_party_id from bookings where job_id = $1',
      [jobId],
    );
    expect(booked!.contractor_party_id).toBe(quoter());
  });

  it('then posts it as for any paid job, to everyone who fits it', async () => {
    const jobId = await paidSiteJob('first_offer');
    const late = at(SITE_QUOTE_FIRST_OFFER_MINUTES);
    expect(await may(jobId, other, late)).toBe(true);
    await claim(jobId, other, late);
    const [booked] = await t.admin<{ contractor_party_id: string }>(
      'select contractor_party_id from bookings where job_id = $1',
      [jobId],
    );
    expect(booked!.contractor_party_id).toBe(other);
  });

  it('ends at the time the record gives, 30 minutes after the claim opened', async () => {
    const jobId = await paidSiteJob('first_offer');
    const held = await withBusiness(t.db, business, (scope) => firstOfferHolder(scope, jobId, at(5)));
    expect(held).toEqual({ partyId: quoter(), endsAt: at(30) });
  });
});

describe('as_usual', () => {
  it('offers the paid job to everyone at once', async () => {
    const jobId = await paidSiteJob('as_usual');
    expect(await may(jobId, other, at(1))).toBe(true);
    expect(await may(jobId, quoter(), at(1))).toBe(true);
    await claim(jobId, other, at(1));
  });
});

describe('the alert for a paid job quoted on site', () => {
  const alertFor = (jobId: string, subjectId: string, now: Date, rest = false) =>
    withBusiness(t.db, business, (scope) =>
      choosePicksAlerts(scope, { jobId, kind: 'claimable', subjectId, ...(rest ? { rest: true } : {}) }, now),
    );
  const ours = (chosen: { contractorPartyId: string }[]) =>
    chosen.map((a) => a.contractorPartyId).filter((id) => id === quoter() || id === other);

  it('goes to the quoting handyman alone first, and the rest hear when his 30 minutes are up', async () => {
    const jobId = await paidSiteJob('first_offer');
    const claimId = await claimOf(jobId);
    expect(ours(await alertFor(jobId, claimId, NOW))).toEqual([quoter()]);
    const queued = await t.db
      .select({ runAt: queueSchema.queueJobs.runAt, payload: queueSchema.queueJobs.payload })
      .from(queueSchema.queueJobs)
      .where(eq(queueSchema.queueJobs.type, 'picks.alert'));
    const later = queued.find(
      (job) =>
        (job.payload as { rest?: boolean; subjectId: string }).rest &&
        (job.payload as { subjectId: string }).subjectId === claimId,
    );
    expect(later?.runAt.toISOString()).toBe(at(SITE_QUOTE_FIRST_OFFER_MINUTES).toISOString());
    expect(ours(await alertFor(jobId, claimId, at(SITE_QUOTE_FIRST_OFFER_MINUTES), true)).sort()).toEqual(
      [quoter(), other].sort(),
    );
  });

  it('goes to everyone at once with as_usual', async () => {
    const jobId = await paidSiteJob('as_usual');
    expect(ours(await alertFor(jobId, await claimOf(jobId), NOW)).sort()).toEqual([quoter(), other].sort());
  });
});
