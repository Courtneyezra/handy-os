/**
 * The worker's run of a finished repair's notice (`landlord.finished_notice`), HAO-1260: the manager who
 * holds the sign-off is told once however many times the work is queued for the same repair, and a manager
 * whose access has ended is told nothing on any channel while the sign-off becomes the desk's. Everyone is
 * invented, on Ofcom's drama numbers.
 */
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { signOffHoldKey, systemActor } from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openException } from '@handy-os/desk';
import { addHome, addLandlord, addTenant, revokeRole } from '@handy-os/identity';
import { createFakePaymentProvider } from '@handy-os/money';
import { createQuoteLink } from '@handy-os/quoting';
import { draftTestQuote } from '@handy-os/quoting/testing';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deadQueueHandlers, queueHandlers } from './handlers';
import { createWorker } from './queue';

const BY = systemActor('repair-finished-notice-worker-test');
const ORIGIN = 'https://app.example.invalid';
const writing = { by: BY, createdFrom: 'staff' as const };
let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
const clock = Date.parse('2026-12-18T10:00:00Z');
const now = () => new Date(clock);
let phoneSerial = 500;
const drama = () => `+447700900${phoneSerial++}`;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
}, 300_000);
afterAll(() => t?.close());

const wiresSent = () => providers.messaging.sent.length + providers.email.sent.length;

async function workerPass() {
  await createWorker({
    db: t.db,
    clock: now,
    handlers: queueHandlers({
      db: t.db,
      providers,
      comms: { providers, now },
      payments: createFakePaymentProvider(),
      webBaseUrl: ORIGIN,
    }),
    deadHandlers: deadQueueHandlers({ db: t.db }),
  }).runDue();
}

/** A finished repair the manager pays for, with the link the notice carries and the sign-off still to give. */
async function finishedRepair(serial: number) {
  const managerPhone = drama();
  const made = await withBusiness(t.db, business, async (scope) => {
    const manager = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone: managerPhone,
      kind: 'manager',
    });
    const home = await addHome(scope, {
      ...writing,
      landlordId: manager.landlordId,
      address: `${serial} Notice Road, Beeston, NG9 2AB`,
      tenants: [],
    });
    const tenant = await addTenant(scope, {
      ...writing,
      landlordId: manager.landlordId,
      propertyId: home.propertyId,
      name: 'Sam Lowe',
      phone: drama(),
    });
    const [tenancy] = await scope.tx
      .select({ tenantPartyId: schema.tenancies.tenantPartyId })
      .from(schema.tenancies)
      .where(eq(schema.tenancies.id, tenant.tenancyId));
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Leaking kitchen sink',
      requestedByPartyId: manager.partyId,
      propertyId: home.propertyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: BY,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective.created:${objectiveId}`,
    });
    const jobId = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      propertyId: home.propertyId,
      customerPartyId: manager.partyId,
      tenantPartyId: tenancy!.tenantPartyId,
      stage: 'in_progress',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: BY,
      subjectId: jobId,
      payload: { objectiveId, stage: 'in_progress' },
      idempotencyKey: `test:job.created:${jobId}`,
      jobId,
    });
    const drafted = await draftTestQuote(scope, jobId, [
      { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
    ]);
    await createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY });
    const completionId = randomUUID();
    await scope.tx.insert(schema.jobCompletions).values({
      id: completionId,
      businessId: scope.businessId,
      jobId,
      verdict: 'happy',
      nothingToReport: true,
      completedBy: BY,
      completedAt: now(),
    });
    await appendEvent(scope, {
      type: 'job.completed',
      actor: BY,
      subjectId: completionId,
      payload: { jobId, signOff: 'happy' },
      idempotencyKey: `test:job.completed:${completionId}`,
      jobId,
    });
    return { jobId, managerId: manager.partyId };
  });
  await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: managerPhone,
      to: business.businessPhone,
      body: 'Hello, I manage the flat.',
      providerMessageId: `SM${randomUUID()}`,
    },
    { now },
  );
  return { ...made, managerPhone };
}

/** The same repair queued again under its own key, as a re-queue or a sweep would after an attempt's ack was lost. */
const queueNotice = (jobId: string, key: string) =>
  withBusiness(t.db, business, (scope) =>
    enqueueJob(
      scope,
      { type: 'landlord.finished_notice', payload: { jobId }, dedupeKey: key, runAt: now() },
      now(),
    ),
  );

const rowsOf = (jobId: string) =>
  t.admin<{ status: string; last_error: string | null }>(
    `select status, last_error from queue.jobs where business_id = $1 and type = 'landlord.finished_notice'
      and payload->>'jobId' = $2 order by created_at, id`,
    [business.businessId, jobId],
  );

describe('the worker running a finished repair’s notice', () => {
  // Intent: HAO-1260 sends the manager one finished-work notice: a second queued run for the same repair
  // finds it sent and adds no message on any channel, and both runs finish without error.
  it('tells the manager once when the same repair is queued twice', async () => {
    const repair = await finishedRepair(740);
    await queueNotice(repair.jobId, `test:notice:${repair.jobId}:first`);
    await workerPass();
    const whatsAppTo = () =>
      providers.messaging.sent.filter(
        (m) => m.channel === 'whatsapp' && m.to.endsWith(repair.managerPhone.slice(-9)),
      );
    expect(whatsAppTo()).toHaveLength(1);
    const after = wiresSent();

    await queueNotice(repair.jobId, `test:notice:${repair.jobId}:again`);
    await workerPass();

    expect(wiresSent()).toBe(after);
    expect(whatsAppTo()).toHaveLength(1);
    expect(await rowsOf(repair.jobId)).toEqual([
      { status: 'done', last_error: null },
      { status: 'done', last_error: null },
    ]);
  });

  // Intent: HAO-1260 blocks the notice for a manager who no longer has the right: nothing goes on any
  // channel, the run ends cleanly, and the desk owns the sign-off with its card up.
  it('tells a manager whose access ended nothing, and leaves the sign-off to the desk', async () => {
    const repair = await finishedRepair(741);
    await withBusiness(t.db, business, (scope) =>
      revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }),
    );
    const before = wiresSent();

    await queueNotice(repair.jobId, `test:notice:${repair.jobId}:revoked`);
    await workerPass();

    expect(wiresSent()).toBe(before);
    expect(await rowsOf(repair.jobId)).toEqual([{ status: 'done', last_error: null }]);
    expect(
      await withBusiness(
        t.db,
        business,
        async (scope) => !!(await openException(scope, signOffHoldKey(repair.jobId))),
      ),
    ).toBe(true);
  });
});
