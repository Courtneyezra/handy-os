/**
 * The first touch of a customer (the page they landed on and the campaign tags they came with) and
 * the founder's count of paid jobs by it: "Record which website page or campaign led to each paid
 * job" (HAO-1294, part page-campaign-attribution).
 *
 * Invented customers on Ofcom's drama-range numbers, on the embedded database, with the two seeded
 * test businesses. A job is paid when its invoice is paid in full: a deposit alone never counts.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAID_JOBS_LISTED, splitTouchRef, systemActor, touchRef } from '@handy-os/contracts';
import { receiveForm, receiveMessage } from '@handy-os/comms';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openEnquiryJob } from '@handy-os/desk';
import { tagJobWithFirstTouch } from '@handy-os/identity';
import { issueInvoice, pricedLine, recordCustomerPayment } from '@handy-os/money';
import { founderBookings } from './founder-bookings';

const NOW = new Date('2026-12-10T12:00:00Z');
const BY = systemActor('test');

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

let serial = 600;
const phone = () => `+447700900${serial++}`;

const formFrom = (
  business: SeededBusiness,
  number: string,
  touch: unknown,
  over: Record<string, unknown> = {},
) =>
  receiveForm(
    t.db,
    business,
    {
      submissionId: randomUUID(),
      name: 'Imogen Hale',
      phone: number,
      message: 'The bathroom sink tap drips.',
      postcode: 'DE1 1AA',
      touch,
      ...over,
    },
    { now: () => NOW },
  );

const whatsappFrom = (business: SeededBusiness, number: string, body: string) =>
  receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${number}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => NOW },
  );

const touchOf = async (partyId: string) =>
  (await t.admin<{ first_touch: unknown }>('select first_touch from parties where id = $1', [partyId]))[0]!
    .first_touch;

/** Open the customer's job, give it their first touch as the desk's intake does, and take payment. */
async function jobFor(
  business: SeededBusiness,
  partyId: string,
  pay: 'deposit' | 'full' | 'none',
): Promise<string> {
  return withBusiness(t.db, business, async (scope) => {
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: partyId, by: BY });
    await tagJobWithFirstTouch(scope, { jobId, by: BY, at: NOW });
    if (pay === 'none') return jobId;
    // An invoice needs the place of the work, which the desk sets while it scopes the job.
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId: business.propertyId })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: BY,
      subjectId: jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `test:projected:${jobId}`,
      jobId,
    });
    const invoice = await issueInvoice(scope, {
      jobId,
      lines: [pricedLine('general_repairs', 'labour', 20_000)],
      paymentOption: 'deposit_then_balance',
      by: BY,
    });
    await recordCustomerPayment(scope, {
      invoiceId: invoice.invoiceId,
      amountPence: pay === 'deposit' ? invoice.dueOnAcceptancePence : invoice.totalGrossPence,
      provider: 'fake',
      providerReference: `pay-${randomUUID()}`,
      receivedAt: new Date(NOW.getTime() - 60_000),
      by: BY,
    });
    return jobId;
  });
}

describe('a form with tags', () => {
  it('records the page and the campaign on the party, with an event that carries the tags and ids only', async () => {
    const number = phone();
    const result = await formFrom(seeded.first, number, {
      page: '/boiler-repair/leeds/',
      source: 'SEO',
      medium: 'organic',
      campaign: 'boiler-repair-leeds',
    });
    expect(result).toMatchObject({ outcome: 'recorded', newParty: true });
    if (result.outcome !== 'recorded') return;
    const kept = {
      page: '/boiler-repair/leeds',
      source: 'seo',
      medium: 'organic',
      campaign: 'boiler-repair-leeds',
      via: 'form',
    };
    expect(await touchOf(result.partyId)).toEqual(kept);
    const events = await t.admin<{ payload: unknown; actor: string; subject_id: string }>(
      `select payload, actor, subject_id from events where type = 'party.first_touch_recorded' and party_id = $1`,
      [result.partyId],
    );
    expect(events).toEqual([{ payload: kept, actor: 'system:intake', subject_id: result.partyId }]);
  });
});

describe('a WhatsApp click with a reference', () => {
  it('strips the reference before the desk sees the words and keeps the touch on the party', async () => {
    const ref = touchRef({ page: '/', source: 'seo', medium: 'organic', campaign: 'derby' })!;
    expect(ref).toBe('(ref _.seo.organic.derby)');
    const result = await whatsappFrom(
      seeded.first,
      phone(),
      `Hi, I'd like a free quote — Handyman in Derby ${ref}`,
    );
    expect(result).toMatchObject({ outcome: 'recorded', newParty: true });
    if (result.outcome !== 'recorded') return;
    const [turn] = await t.admin<{ body: string }>('select body from turns where id = $1', [result.turnId]);
    expect(turn!.body).toBe("Hi, I'd like a free quote — Handyman in Derby");
    expect(await touchOf(result.partyId)).toEqual({
      page: '/',
      source: 'seo',
      medium: 'organic',
      campaign: 'derby',
      via: 'whatsapp',
    });
  });

  it('a message that is only the reference keeps a greeting, and a plain message carries no touch', async () => {
    const only = await whatsappFrom(seeded.first, phone(), '(ref boiler-repair_leeds.-.-.-)');
    const plain = await whatsappFrom(seeded.first, phone(), 'Hello there');
    if (only.outcome !== 'recorded' || plain.outcome !== 'recorded') throw new Error('not recorded');
    const [turn] = await t.admin<{ body: string }>('select body from turns where id = $1', [only.turnId]);
    expect(turn!.body).toBe('Hi');
    expect(await touchOf(only.partyId)).toEqual({ page: '/boiler-repair/leeds', via: 'whatsapp' });
    expect(await touchOf(plain.partyId)).toBeNull();
  });

  it('writes a reference the intake reads back, so the website script and the intake agree', () => {
    const touch = {
      page: '/gutter-cleaning/nottingham',
      source: 'seo',
      campaign: 'gutter-cleaning-nottingham',
    };
    expect(splitTouchRef(`Hi ${touchRef(touch)}`)).toEqual({ body: 'Hi', touch });
  });
});

describe('a returning customer', () => {
  it('keeps the first touch whatever page they come from next, and the job takes it', async () => {
    const number = phone();
    const first = await formFrom(seeded.first, number, { page: '/boiler-repair/leeds', campaign: 'spring' });
    const again = await formFrom(seeded.first, number, { page: '/', source: 'google', campaign: 'summer' });
    const text = await whatsappFrom(seeded.first, number, `Hi ${touchRef({ page: '/privacy' })}`);
    if (first.outcome !== 'recorded' || again.outcome !== 'recorded' || text.outcome !== 'recorded')
      throw new Error('not recorded');
    expect(again.partyId).toBe(first.partyId);
    expect(text.partyId).toBe(first.partyId);
    expect(await touchOf(first.partyId)).toEqual({
      page: '/boiler-repair/leeds',
      campaign: 'spring',
      via: 'form',
    });
    expect(
      await t.admin(`select 1 from events where type = 'party.first_touch_recorded' and party_id = $1`, [
        first.partyId,
      ]),
    ).toHaveLength(1);

    const jobId = await jobFor(seeded.first, first.partyId, 'none');
    const [job] = await t.admin<{ first_touch: unknown }>('select first_touch from jobs where id = $1', [
      jobId,
    ]);
    expect(job!.first_touch).toEqual({ page: '/boiler-repair/leeds', campaign: 'spring', via: 'form' });
    const tagged = await t.admin(
      `select payload from events where type = 'job.touch_tagged' and job_id = $1`,
      [jobId],
    );
    expect(tagged).toEqual([{ payload: { page: '/boiler-repair/leeds', campaign: 'spring', via: 'form' } }]);
    // A second go at the same job writes nothing.
    await withBusiness(t.db, seeded.first, (scope) =>
      tagJobWithFirstTouch(scope, { jobId, by: BY, at: NOW }).then((r) => expect(r.tagged).toBe(false)),
    );
  });
});

describe('a missing, unknown or forged tag', () => {
  it('never refuses the form: bad fields are dropped, good ones kept, and nothing is kept when none pass', async () => {
    const cases: [unknown, unknown][] = [
      [undefined, null],
      [{}, null],
      ['not an object', null],
      [{ page: 42, campaign: ['x'] }, null],
      [{ page: 'https://evil.example.invalid/x', campaign: 'a b' }, null],
      [{ page: '/ok/page?x=1', campaign: '<script>alert(1)</script>', source: 'x'.repeat(100) }, null],
      [
        { page: '/ok/page', campaign: "x'; drop table parties;--" },
        { page: '/ok/page', via: 'form' },
      ],
      [
        { campaign: 'Never-Seen-Before-Campaign', page: '../etc/passwd' },
        { campaign: 'never-seen-before-campaign', via: 'form' },
      ],
    ];
    for (const [touch, expected] of cases) {
      const result = await formFrom(seeded.first, phone(), touch);
      expect(result.outcome).toBe('recorded');
      if (result.outcome !== 'recorded') return;
      expect(await touchOf(result.partyId)).toEqual(expected);
    }
  });

  it('ignores a forged WhatsApp reference but still removes it from the words', async () => {
    const result = await whatsappFrom(seeded.first, phone(), 'Hi (ref ..<b>.x.y)');
    const odd = await whatsappFrom(seeded.first, phone(), 'Hi (ref UPPER_CASE.-.-.-)');
    if (result.outcome !== 'recorded' || odd.outcome !== 'recorded') throw new Error('not recorded');
    expect(await touchOf(result.partyId)).toBeNull();
    // A reference typed in capitals is read as lower case.
    expect(await touchOf(odd.partyId)).toEqual({ page: '/upper/case', via: 'whatsapp' });
  });
});

describe('who books: paid jobs by page and campaign', () => {
  it('counts a job paid in full under its first page and campaign, each count naming its jobs', async () => {
    const a = await formFrom(seeded.first, phone(), {
      page: '/who-books/page-a',
      campaign: 'who-books-camp',
    });
    const b = await formFrom(seeded.first, phone(), {
      page: '/who-books/page-a',
      campaign: 'who-books-camp',
    });
    const c = await formFrom(seeded.first, phone(), { page: '/who-books/page-b' });
    if (a.outcome !== 'recorded' || b.outcome !== 'recorded' || c.outcome !== 'recorded')
      throw new Error('not recorded');
    const paidA = await jobFor(seeded.first, a.partyId, 'full');
    const paidB = await jobFor(seeded.first, b.partyId, 'full');
    const paidC = await jobFor(seeded.first, c.partyId, 'full');
    const view = await withBusiness(t.db, seeded.first, (scope) => founderBookings(scope, NOW));
    const page = (name: string) => view.paidBy.page.find((g) => g.group === name);
    expect(page('/who-books/page-a')?.paid).toBe(2);
    expect(
      page('/who-books/page-a')
        ?.jobs.map((j) => j.jobId)
        .sort(),
    ).toEqual([paidA, paidB].sort());
    expect(page('/who-books/page-b')).toMatchObject({
      paid: 1,
      jobs: [{ jobId: paidC, customer: 'Imogen Hale' }],
    });
    expect(view.paidBy.campaign.find((g) => g.group === 'who-books-camp')?.paid).toBe(2);
    expect(PAID_JOBS_LISTED).toBeGreaterThanOrEqual(2);
  });

  it('never counts a deposit that did not reach paid, or an unpaid job', async () => {
    const d = await formFrom(seeded.first, phone(), { page: '/deposit-only/page' });
    if (d.outcome !== 'recorded') throw new Error('not recorded');
    await jobFor(seeded.first, d.partyId, 'deposit');
    await jobFor(seeded.first, d.partyId, 'none');
    const view = await withBusiness(t.db, seeded.first, (scope) => founderBookings(scope, NOW));
    expect(view.paidBy.page.find((g) => g.group === '/deposit-only/page')).toBeUndefined();
  });

  it('puts a paid job with no touch in unknown', async () => {
    const plain = await whatsappFrom(seeded.first, phone(), 'Hello, a shelf needs putting up');
    if (plain.outcome !== 'recorded') throw new Error('not recorded');
    await jobFor(seeded.first, plain.partyId, 'full');
    const view = await withBusiness(t.db, seeded.first, (scope) => founderBookings(scope, NOW));
    expect(view.paidBy.page.find((g) => g.group === 'unknown')?.paid).toBeGreaterThanOrEqual(1);
    expect(view.paidBy.campaign.find((g) => g.group === 'unknown')?.paid).toBeGreaterThanOrEqual(1);
  });

  it('keeps the two businesses apart: a touch and its paid job are only in their own business', async () => {
    const own = await formFrom(seeded.first, phone(), { page: '/separate/first-business' });
    const other = await formFrom(seeded.second, phone(), { page: '/separate/second-business' });
    if (own.outcome !== 'recorded' || other.outcome !== 'recorded') throw new Error('not recorded');
    await jobFor(seeded.first, own.partyId, 'full');
    await jobFor(seeded.second, other.partyId, 'full');
    const first = await withBusiness(t.db, seeded.first, (scope) => founderBookings(scope, NOW));
    const second = await withBusiness(t.db, seeded.second, (scope) => founderBookings(scope, NOW));
    const names = (view: typeof first) => view.paidBy.page.map((g) => g.group);
    expect(names(first)).toContain('/separate/first-business');
    expect(names(first)).not.toContain('/separate/second-business');
    expect(names(second)).toContain('/separate/second-business');
    expect(names(second)).not.toContain('/separate/first-business');
  });
});

describe('website page tests: a version counted from enquiry through to paid', () => {
  it('carries the version of the page first seen from a form onto the party, the job and the founder’s count', async () => {
    const a = await formFrom(seeded.first, phone(), { page: '/', version: 'home-price-first' });
    const b = await formFrom(seeded.first, phone(), { page: '/', version: 'home-standard' });
    const c = await formFrom(seeded.first, phone(), { page: '/nottingham', version: 'city-price-first' });
    if (a.outcome !== 'recorded' || b.outcome !== 'recorded' || c.outcome !== 'recorded')
      throw new Error('not recorded');
    expect(await touchOf(a.partyId)).toEqual({ page: '/', version: 'home-price-first', via: 'form' });
    const paidA = await jobFor(seeded.first, a.partyId, 'full');
    await jobFor(seeded.first, b.partyId, 'full');
    await jobFor(seeded.first, c.partyId, 'deposit');
    const [job] = await t.admin<{ first_touch: unknown }>('select first_touch from jobs where id = $1', [
      paidA,
    ]);
    expect(job!.first_touch).toMatchObject({ version: 'home-price-first' });

    const view = await withBusiness(t.db, seeded.first, (scope) => founderBookings(scope, NOW));
    const home = view.websiteTests.find((w) => w.test === 'home')!;
    expect(home.versions.map((v) => [v.group, v.paid])).toEqual([
      ['home-price-first', 1],
      ['home-standard', 1],
    ]);
    expect(home.versions[0]!.jobs).toMatchObject([{ jobId: paidA, customer: 'Imogen Hale' }]);
    // A deposit alone is no paid job, so the city test shows none yet.
    expect(view.websiteTests.find((w) => w.test === 'city')!.versions).toEqual([]);
    expect(view.paidBy.version.find((g) => g.group === 'home-price-first')?.paid).toBe(1);
  });

  it('carries the version in a WhatsApp reference, and drops a version that is not one of the closed pairs', async () => {
    const ref = touchRef({ page: '/derby', version: 'city-price-first' })!;
    expect(ref).toBe('(ref derby.-.-.-.city-price-first)');
    const result = await whatsappFrom(seeded.first, phone(), `Hi ${ref}`);
    const forged = await formFrom(seeded.first, phone(), { page: '/derby', version: 'home-evil' });
    const swapped = await whatsappFrom(seeded.first, phone(), 'Hi (ref derby.-.-.-.bogus)');
    if (result.outcome !== 'recorded' || forged.outcome !== 'recorded' || swapped.outcome !== 'recorded')
      throw new Error('not recorded');
    expect(await touchOf(result.partyId)).toEqual({
      page: '/derby',
      version: 'city-price-first',
      via: 'whatsapp',
    });
    expect(await touchOf(forged.partyId)).toEqual({ page: '/derby', via: 'form' });
    expect(await touchOf(swapped.partyId)).toEqual({ page: '/derby', via: 'whatsapp' });
    expect(splitTouchRef('Hi (ref derby.-.-.-)').touch).toEqual({ page: '/derby' });
  });

  it('keeps the two businesses apart: a version counts only in the business whose page it was', async () => {
    const own = await formFrom(seeded.first, phone(), { page: '/', version: 'service-price-first' });
    const other = await formFrom(seeded.second, phone(), { page: '/', version: 'service-standard' });
    if (own.outcome !== 'recorded' || other.outcome !== 'recorded') throw new Error('not recorded');
    await jobFor(seeded.first, own.partyId, 'full');
    await jobFor(seeded.second, other.partyId, 'full');
    const first = await withBusiness(t.db, seeded.first, (scope) => founderBookings(scope, NOW));
    const second = await withBusiness(t.db, seeded.second, (scope) => founderBookings(scope, NOW));
    const versions = (view: typeof first) => view.paidBy.version.map((g) => g.group);
    expect(versions(first)).toContain('service-price-first');
    expect(versions(first)).not.toContain('service-standard');
    expect(versions(second)).toContain('service-standard');
    expect(versions(second)).not.toContain('service-price-first');
  });
});
