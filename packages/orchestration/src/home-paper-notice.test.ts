/**
 * What a landlord on the plan is told about a home's papers. The intent is the rental-database pack
 * (HAO-765 piece 1): a message 60 days before a paper runs out, and once a new paper is kept a message
 * that the rental-database entry needs updating within 28 days, with a reminder on day 21. Only homes
 * on the landlord plan are told, each paper once, and a paper a newer one has replaced says nothing.
 * The real notices over an embedded Postgres and fake message providers; everyone here is invented,
 * on Ofcom's drama numbers.
 */
import { createFakeProviders, triedThroughSuspension, type FakeProviders } from '@handy-os/comms/testing';
import { queueMaxAttempts, systemActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addHome, addLandlord } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { and, eq, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addPaper, markEntryUpdated, preparePaper } from './home-papers';
import { queueExpiringPapers, sendHomePaperNotice } from './home-paper-notice';
import type { AddPaperRequest } from '@handy-os/contracts';

const schemaPapers = schema.homePapers;
const BY = systemActor('home-paper-notice-test');
const ORIGIN = 'https://app.example.invalid';
const TODAY = new Date('2026-12-04T10:00:00Z');
const on = (day: string) => new Date(`${day}T10:00:00Z`);

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let serial = 940;
const store = memoryObjectStore();

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
}, 300_000);
afterAll(() => t?.close());

async function aLandlord(onPlan: boolean) {
  const phone = `+447700900${serial}`;
  const address = `${serial++} Test Road, Beeston, NG9 2AB`;
  const { landlordId, propertyId } = await withBusiness(t.db, business, async (scope) => {
    const writing = { by: BY, createdFrom: 'staff' as const };
    const landlord = await addLandlord(scope, { ...writing, name: 'Robin Example', phone, kind: 'landlord' });
    const home = await addHome(scope, { ...writing, landlordId: landlord.landlordId, address, tenants: [] });
    return { landlordId: landlord.landlordId, propertyId: home.propertyId };
  });
  if (onPlan) await joinedPlan(t.db, business, { landlordId, propertyIds: [propertyId], at: TODAY });
  return { landlordId, propertyId, phone, address };
}

/** A paper filed through the real upload steps; its id is read back from the record. */
async function file(
  home: { landlordId: string; propertyId: string },
  paper: Omit<AddPaperRequest, 'documentId'>,
  at: Date,
) {
  const bytes = Buffer.from(`%PDF-1.4 ${paper.kind} ${paper.dueOn}`);
  const granted = await withBusiness(t.db, business, (scope) =>
    preparePaper(
      scope,
      {
        ...home,
        by: BY,
        contentType: 'application/pdf',
        byteLength: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      },
      store,
    ),
  );
  expect(await store.receive(granted.url.split('/').pop()!, bytes, 'application/pdf')).toBe(true);
  await withBusiness(t.db, business, (scope) =>
    addPaper(scope, { ...home, by: BY, ...paper, documentId: granted.documentId }, store, at),
  );
  return withBusiness(t.db, business, async (scope) => {
    const [row] = await scope.tx
      .select({ id: schemaPapers.id })
      .from(schemaPapers)
      .where(
        and(
          eq(schemaPapers.businessId, scope.businessId),
          eq(schemaPapers.propertyId, home.propertyId),
          eq(schemaPapers.documentId, granted.documentId),
        ),
      );
    return row!.id;
  });
}

const told = (phone: string) =>
  providers.messaging.sent.filter((message) => message.to.endsWith(phone)).map((message) => message.body);

const send = (paperId: string, notice: 'expiring' | 'filed' | 'update_due', at: Date) =>
  sendHomePaperNotice(
    t.db,
    business,
    { paperId, notice },
    { providers, now: () => at, publicSiteOrigin: ORIGIN },
  );

const queue = (at: Date) => withBusiness(t.db, business, (scope) => queueExpiringPapers(scope, at));

describe('a paper that runs out within 60 days', () => {
  it('is queued for a plan home, and the landlord is told once with the date it runs out', async () => {
    const home = await aLandlord(true);
    const gas = await file(home, { kind: 'gas_safety', issuedOn: '2026-02-02', dueOn: '2027-02-01' }, TODAY);
    expect(await queue(TODAY)).toContain(gas);
    expect(await queue(TODAY)).toContain(gas);
    const jobs = await withBusiness(t.db, business, (scope) =>
      scope.tx.execute<{ n: number }>(
        sql`select count(*)::int as n from queue.jobs
          where type = 'home_paper.notice' and payload->>'paperId' = ${gas} and payload->>'notice' = 'expiring'`,
      ),
    );
    expect((jobs as unknown as { rows: Array<{ n: number }> }).rows[0]!.n).toBe(1);

    expect(await send(gas, 'expiring', TODAY)).toBe('sent');
    // A retried job is the same send: the gate answers it from its record and sends nothing more.
    expect(await send(gas, 'expiring', TODAY)).toBe('sent');
    expect(told(home.phone)).toEqual([
      `Hi Robin, the gas safety record for ${home.address} runs out on 1 February 2027. Once you have the new one, add it on your page: ${ORIGIN}/my-homes/homes/${home.propertyId}`,
    ]);
  });

  // Intent (a reported defect: a queued send had fewer keys than its job has tries, so a provider
  // refusing sends for longer than its first few tries left the later ones nothing to send with).
  it('tells the landlord on the last try of its job while Twilio refuses every send before it', async () => {
    const home = await aLandlord(true);
    const gas = await file(home, { kind: 'gas_safety', issuedOn: '2026-02-03', dueOn: '2027-02-02' }, TODAY);
    const tries = queueMaxAttempts('home_paper.notice');
    const told = await triedThroughSuspension(tries, (suspended) =>
      sendHomePaperNotice(
        t.db,
        business,
        { paperId: gas, notice: 'expiring' },
        { providers: suspended, now: () => TODAY, publicSiteOrigin: ORIGIN },
      ),
    );
    expect(told.outcomes).toEqual([
      ...Array<{ threw: string }>(tries - 1).fill({
        threw: 'the landlord has not been told of their plan (retry)',
      }),
      'sent',
    ]);
    expect(told.sent).toEqual([
      expect.objectContaining({
        to: home.phone,
        body: `Hi Robin, the gas safety record for ${home.address} runs out on 2 February 2027. Once you have the new one, add it on your page: ${ORIGIN}/my-homes/homes/${home.propertyId}`,
      }),
    ]);
  });

  it('is not queued when it runs out in 61 days, or has run out', async () => {
    const home = await aLandlord(true);
    const later = await file(home, { kind: 'electrical', dueOn: '2027-02-03' }, TODAY);
    const gone = await file(home, { kind: 'gas_safety', issuedOn: '2025-11-01', dueOn: '2026-12-03' }, TODAY);
    expect(await queue(TODAY)).not.toEqual(expect.arrayContaining([later]));
    expect(await queue(TODAY)).not.toEqual(expect.arrayContaining([gone]));
    expect(await send(gone, 'expiring', TODAY)).toBe('not_due');
    expect(told(home.phone)).toEqual([]);
  });

  it('says nothing about a home that is not on the plan', async () => {
    const home = await aLandlord(false);
    const gas = await file(home, { kind: 'gas_safety', issuedOn: '2026-02-02', dueOn: '2027-02-01' }, TODAY);
    expect(await queue(TODAY)).not.toContain(gas);
    expect(await send(gas, 'expiring', TODAY)).toBe('not_due');
    expect(await send(gas, 'filed', TODAY)).toBe('not_due');
    expect(told(home.phone)).toEqual([]);
  });

  it('says nothing once a newer paper of the same kind has been kept', async () => {
    const home = await aLandlord(true);
    const old = await file(home, { kind: 'gas_safety', issuedOn: '2026-02-02', dueOn: '2027-02-01' }, TODAY);
    await file(home, { kind: 'gas_safety', issuedOn: '2026-12-01', dueOn: '2027-12-01' }, TODAY);
    expect(await send(old, 'expiring', TODAY)).toBe('not_due');
    expect(told(home.phone)).toEqual([]);
  });
});

describe('a new paper', () => {
  it('tells the landlord at once to update their entry, and again on day 21 unless a newer one was kept', async () => {
    const home = await aLandlord(true);
    const first = await file(home, { kind: 'electrical', dueOn: '2031-12-01' }, TODAY);
    expect(await send(first, 'filed', TODAY)).toBe('sent');
    expect(await send(first, 'update_due', on('2026-12-25'))).toBe('sent');
    expect(told(home.phone)).toEqual([
      `Hi Robin, we have kept the new electrical safety report for ${home.address}. If this home is on the rental database, update its entry within 28 days. Your answers are here: ${ORIGIN}/my-homes/homes/${home.propertyId}`,
      `Hi Robin, a reminder: the electrical safety report for ${home.address} was added 21 days ago, and a rental database entry must be updated within 28 days. Your answers are here: ${ORIGIN}/my-homes/homes/${home.propertyId}`,
    ]);

    const second = await file(home, { kind: 'electrical', dueOn: '2032-12-01' }, on('2026-12-10'));
    expect(await send(first, 'update_due', on('2026-12-26'))).toBe('not_due');
    expect(await send(second, 'filed', on('2026-12-10'))).toBe('sent');
  });

  it('does not remind on day 21 once the landlord has said their entry is updated', async () => {
    const home = await aLandlord(true);
    const paper = await file(home, { kind: 'electrical', dueOn: '2031-12-01' }, TODAY);
    await withBusiness(t.db, business, (scope) =>
      markEntryUpdated(scope, { ...home, paperId: paper, by: BY }, on('2026-12-12')),
    );
    expect(await send(paper, 'update_due', on('2026-12-25'))).toBe('not_due');
    expect(told(home.phone)).toEqual([]);
  });
});
