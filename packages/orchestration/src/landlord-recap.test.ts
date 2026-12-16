import { randomUUID } from 'node:crypto';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addHome, addLandlord, partyForTypedPhone } from '@handy-os/identity';
import { credit, debit, postEntry, refundCustomer } from '@handy-os/money';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordHomeIssue } from './home-issues';
import { landlordRecapFacts } from './landlord-recap';

const BY = systemActor('recap-test');
const writing = { by: BY, createdFrom: 'staff' as const };
let t: TestDatabase;
let businesses: SeededBusinesses;
let landlordId: string;
let propertyId: string;
let emptyPropertyId: string;
let otherLandlordId: string;
let from: Date;
let until: Date;
const first = <T>(run: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, businesses.first, run);

beforeAll(async () => {
  t = await createTestDatabase();
  businesses = await seedTestBusinesses(t.db);
  from = new Date(Date.now() - 60_000);
  await first(async (scope) => {
    const landlord = await addLandlord(scope, {
      ...writing,
      name: 'Priya Example',
      phone: '+447700900980',
      kind: 'landlord',
    });
    landlordId = landlord.landlordId;
    propertyId = (
      await addHome(scope, {
        ...writing,
        landlordId,
        address: '14 Test Road, Beeston, NG9 2AB',
        tenants: [{ name: 'Maya Example', phone: '+447700900981' }],
      })
    ).propertyId;
    emptyPropertyId = (
      await addHome(scope, { ...writing, landlordId, address: '16 Test Road, Beeston, NG9 2AB', tenants: [] })
    ).propertyId;
    const tenant = await partyForTypedPhone(scope, {
      ...writing,
      name: 'Maya Example',
      phone: '+447700900981',
    });
    await recordHomeIssue(scope, {
      tenantPartyId: tenant.partyId,
      propertyId,
      kind: 'sorted',
      title: 'The reset stopped the leak',
      jobId: null,
      by: BY,
    });
    await recordHomeIssue(scope, {
      tenantPartyId: tenant.partyId,
      propertyId,
      kind: 'wish',
      title: 'Hang a shelf',
      jobId: null,
      by: BY,
    });
    const at = new Date();
    const objectiveId = randomUUID();
    const jobId = randomUUID();
    const completionId = randomUUID();
    const invoiceId = randomUUID();
    const paymentId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Repair the tap',
      requestedByPartyId: landlord.partyId,
      propertyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: BY,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `objective:${objectiveId}`,
    });
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      propertyId,
      customerPartyId: landlord.partyId,
      stage: 'done',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: BY,
      subjectId: jobId,
      jobId,
      payload: { objectiveId, stage: 'done' },
      idempotencyKey: `job:${jobId}`,
    });
    await scope.tx.insert(schema.jobCompletions).values({
      id: completionId,
      businessId: scope.businessId,
      jobId,
      completedBy: BY,
      completedAt: at,
      verdict: 'happy',
      nothingToReport: true,
      customerSignedBy: partyActor(landlord.partyId),
      customerSignedAt: at,
      validationStatus: 'passed',
    });
    await appendEvent(scope, {
      type: 'job.completed',
      actor: BY,
      subjectId: completionId,
      jobId,
      payload: { jobId, signOff: 'happy' },
      idempotencyKey: `completed:${jobId}`,
      occurredAt: at,
    });
    await scope.tx.insert(schema.invoices).values({
      id: invoiceId,
      businessId: scope.businessId,
      jobId,
      customerPartyId: landlord.partyId,
      number: 10,
      lines: [],
      paymentOption: 'pay_in_full',
      totalGrossPence: 61200,
      vatPence: 0,
      dueOnAcceptancePence: 61200,
      cisInScope: false,
      status: 'paid',
      issuedAt: at,
    });
    await appendEvent(scope, {
      type: 'invoice.issued',
      actor: BY,
      subjectId: invoiceId,
      jobId,
      payload: {
        jobId,
        paymentOption: 'pay_in_full',
        totalGrossPence: 61200,
        vatPence: 0,
        dueOnAcceptancePence: 61200,
        cisInScope: false,
      },
      idempotencyKey: `invoice:${invoiceId}`,
    });
    const entry = await postEntry(scope, {
      kind: 'customer_payment',
      jobId,
      occurredAt: at,
      postings: [debit('provider_clearing', 61200), credit('sales', 61200)],
      by: BY,
      idempotencyKey: `payment:${paymentId}`,
    });
    const taxPoint = at.toISOString().slice(0, 10);
    await scope.tx.insert(schema.payments).values({
      id: paymentId,
      businessId: scope.businessId,
      invoiceId,
      jobId,
      kind: 'full',
      amountPence: 61200,
      taxPoint,
      vatPence: 0,
      vatDuePence: 0,
      vatScheme: 'not_registered',
      provider: 'fixture',
      providerReference: paymentId,
      ledgerEntryId: entry.entryId,
      receivedAt: at,
    });
    await appendEvent(scope, {
      type: 'payment.received',
      actor: BY,
      subjectId: paymentId,
      jobId,
      payload: { invoiceId, kind: 'full', amountPence: 61200, taxPoint, vatDuePence: 0 },
      idempotencyKey: `received:${paymentId}`,
    });
    await refundCustomer(scope, { jobId, amountPence: 1200, by: BY, at, idempotencyKey: `refund:${jobId}` });
    const visitId = randomUUID();
    const day = at.toISOString().slice(0, 10);
    await scope.tx.insert(schema.homeVisits).values({
      id: visitId,
      businessId: scope.businessId,
      landlordId,
      propertyId,
      status: 'done',
      dueOn: day,
      day,
      slot: 'am',
      contractorPartyId: businesses.first.parties.contractor,
      bookedBy: BY,
      bookedAt: at,
      bookingNo: 1,
      startedAt: at,
      finishedAt: at,
      finishedBy: businesses.first.parties.contractor,
    });
    await appendEvent(scope, {
      type: 'home_visit.finished',
      actor: BY,
      subjectId: visitId,
      payload: {},
      idempotencyKey: `visit:${visitId}`,
      occurredAt: at,
    });
    const other = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone: '+447700900982',
      kind: 'landlord',
    });
    otherLandlordId = other.landlordId;
    await addHome(scope, {
      ...writing,
      landlordId: otherLandlordId,
      address: '3 Test Street, Beeston, NG9 2AC',
      tenants: [],
    });
  });
  until = new Date(Date.now() + 60_000);
});
afterAll(() => t?.close());

describe('HAO-568 home recap figures', () => {
  it('counts recorded sorted issues for the correct home and period, without counting wishes or another landlord', async () => {
    const facts = await first((scope) => landlordRecapFacts(scope, { landlordId, from, until }));
    expect(facts.find((home) => home.propertyId === propertyId)).toMatchObject({
      repairs: 1,
      sorted: 1,
      visits: 1,
      spentPence: 60000,
    });
    expect(facts.find((home) => home.propertyId === emptyPropertyId)).toMatchObject({
      repairs: 0,
      sorted: 0,
      visits: 0,
      spentPence: 0,
    });
    const other = await first((scope) =>
      landlordRecapFacts(scope, { landlordId: otherLandlordId, from, until }),
    );
    expect(other).toHaveLength(1);
    expect(other[0]).toMatchObject({ sorted: 0 });
    const outside = await first((scope) =>
      landlordRecapFacts(scope, { landlordId, from: until, until: new Date(until.getTime() + 60_000) }),
    );
    expect(outside.find((home) => home.propertyId === propertyId)).toMatchObject({ sorted: 0 });
    const second = await withBusiness(t.db, businesses.second, (scope) =>
      landlordRecapFacts(scope, { landlordId, from, until }),
    );
    expect(second).toEqual([]);
  });
});
