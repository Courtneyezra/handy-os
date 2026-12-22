/**
 * The worker's own run of a desk press's queued replacement send (`quote.send_link`), seeded the way the
 * press leaves it: a repair handed to a new holder, a replacement link made under the press's tag, and
 * the payer's message unread. The captain's choice: match every retry to the verified link and close
 * only after the matching send, so the worker sends the exact replacement to the named holder once the
 * message is read, sends nothing for a superseded one, and never closes the sign-off hold itself.
 * Everyone is invented, on Ofcom's drama numbers.
 */
import { attributeTurnToJob, receiveMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { signOffHoldKey, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  blockFinishedNotice,
  createCaseFile,
  handOffSignOff,
  openException,
  openRepair,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { addHome, addLandlord, revokeRole } from '@handy-os/identity';
import { createFakePaymentProvider } from '@handy-os/money';
import {
  approveOrEditQuote,
  newQuoteLinkToken,
  quoteRecoveriesOf,
  rotateJobQuoteLinks,
  sendQuoteLinkAgain,
} from '@handy-os/quoting';
import { draftTestQuote } from '@handy-os/quoting/testing';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deadQueueHandlers, queueHandlers } from './handlers';
import { createWorker } from './queue';

const BY = systemActor('repair-recovery-worker-test');
const ORIGIN = 'https://app.example.invalid';
const writing = { by: BY, createdFrom: 'staff' as const };
let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let clock = Date.parse('2026-12-18T10:00:00Z');
const now = () => new Date(clock);
let phoneSerial = 400;
const drama = () => `+447700900${phoneSerial++}`;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
}, 300_000);
afterAll(() => t?.close());

/** Everything either fake transport has taken. */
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

/** Every row of the version's send, in the order the queue made them, with how each ended. */
const rowsOf = (versionId: string) =>
  t.admin<{ id: string; status: string; last_error: string | null; payload: Record<string, unknown> }>(
    `select id, status, last_error, payload from queue.jobs where business_id = $1
      and type = 'quote.send_link' and payload->>'versionId' = $2 order by created_at, id`,
    [business.businessId, versionId],
  );

const pending = (versionId: string) =>
  t.admin<{ payload: Record<string, unknown>; run_at: Date | string }>(
    `select payload, run_at from queue.jobs where business_id = $1 and type = 'quote.send_link'
      and status = 'pending' and payload->>'versionId' = $2 order by run_at, id`,
    [business.businessId, versionId],
  );

/** The clock walks to the queued job's own time, as a running worker's would, then the worker runs. */
async function runNext(versionId: string) {
  const [due] = await pending(versionId);
  clock = new Date(due!.run_at).getTime();
  await workerPass();
}

/** A held repair with the desk's replacement made under the press's tag and the payer's message unread. */
async function pressedRepair(serial: number) {
  const successorPhone = drama();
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
      address: `${serial} Worker Road, Beeston, NG9 2AB`,
      tenants: [],
    });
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
    const linkId = randomUUID();
    await scope.tx.insert(schema.quoteLinks).values({
      id: linkId,
      businessId: scope.businessId,
      quoteId: drafted.quoteId,
      token: newQuoteLinkToken(scope.businessId),
      createdBy: BY,
    });
    await appendEvent(scope, {
      type: 'quote.link_created',
      actor: BY,
      subjectId: linkId,
      payload: { quoteId: drafted.quoteId },
      idempotencyKey: `quote.link_created:${drafted.quoteId}`,
      jobId,
    });
    await openRepair(scope, jobId, BY);
    await revokeRole(scope, { partyId: manager.partyId, role: 'landlord', by: BY });
    const next = await addLandlord(scope, {
      ...writing,
      name: 'Alex Example',
      phone: successorPhone,
      kind: 'manager',
    });
    await scope.tx
      .update(schema.properties)
      .set({ managingPartyId: next.partyId })
      .where(
        and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, home.propertyId)),
      );
    await appendEvent(scope, {
      type: 'property.landlord_recorded',
      actor: BY,
      subjectId: home.propertyId,
      payload: {},
      idempotencyKey: `test:property.landlord_recorded:${home.propertyId}`,
    });
    return { jobId, managerId: manager.partyId, successorId: next.partyId, ...drafted };
  });
  await approveOrEditQuote(t.db, business, {
    versionId: made.versionId,
    byPartyId: business.parties.operator,
  });
  await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: successorPhone,
      to: business.businessPhone,
      body: 'Hello, I manage the flat now.',
      providerMessageId: `SM${randomUUID()}`,
    },
    { now },
  );
  await withBusiness(t.db, business, (scope) =>
    blockFinishedNotice(scope, { jobId: made.jobId, recipientPartyId: made.managerId, by: BY }),
  );
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: managerPhone,
      to: business.businessPhone,
      body: 'Does that price include the parts?',
      providerMessageId: `SM${randomUUID()}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  await withBusiness(t.db, business, (scope) =>
    attributeTurnToJob(scope, { turnId: arrived.turnId, jobId: made.jobId, by: BY }),
  );
  // The press: it hands the sign-off to the successor and makes the replacement under its own tag, then
  // asks for the send, which waits on the message.
  const recovery = await withBusiness(t.db, business, async (scope) => {
    const open = (await openException(scope, signOffHoldKey(made.jobId)))!;
    const tag = `${open.id}:repair`;
    await rotateJobQuoteLinks(scope, { jobId: made.jobId, generation: 'press', by: BY, recovery: tag });
    await handOffSignOff(scope, {
      jobId: made.jobId,
      toPartyId: made.successorId,
      by: BY,
      at: now(),
      keepHold: true,
      exceptionId: open.id,
    });
    return tag;
  });
  const sent = await sendQuoteLinkAgain(t.db, business, {
    providers,
    publicSiteOrigin: ORIGIN,
    now: now(),
    jobId: made.jobId,
    quoteId: made.quoteId,
    versionId: made.versionId,
    toPartyId: made.successorId,
    recovery,
  });
  expect(sent.outcome).toBe('unread');
  const [row] = await t.admin<{ token: string }>(
    'select token from quote_links where business_id = $1 and quote_id = $2',
    [business.businessId, made.quoteId],
  );
  return { ...made, successorPhone, arrived, recovery, link: `${ORIGIN}/q/${row!.token}` };
}

async function deskReads(repair: Awaited<ReturnType<typeof pressedRepair>>) {
  const { file } = openConversation(
    { personId: repair.arrived.partyId, text: 'Does that price include the parts?' },
    { newId: () => randomUUID(), now },
  );
  file.turns[0]!.id = repair.arrived.turnId;
  file.turns[0]!.handledBy = 'service';
  await withBusiness(t.db, business, (scope) =>
    createCaseFile(scope, {
      file,
      conversationId: repair.arrived.conversationId,
      partyId: repair.arrived.partyId,
      jobId: repair.jobId,
      by: BY,
    }),
  );
}

const holdUp = (jobId: string) =>
  withBusiness(t.db, business, async (scope) => !!(await openException(scope, signOffHoldKey(jobId))));

describe('the worker running a desk press’s queued replacement send', () => {
  // Intent: match every retry to the verified link; close only after the matching send.
  it('sends nothing while the payer’s message is unread, then the exact replacement to the named holder, and leaves the hold to the desk', async () => {
    const repair = await pressedRepair(730);
    const [original] = await rowsOf(repair.versionId);
    const queued = original!.payload;
    expect(original!.status).toBe('pending');
    expect(queued).toMatchObject({ again: true, toPartyId: repair.successorId, recovery: repair.recovery });
    const before = wiresSent();

    await runNext(repair.versionId);
    expect(wiresSent()).toBe(before);
    // The unread run finished its own row and made a distinct one, not a backoff of the same row.
    const [finished, requeued, ...more] = await rowsOf(repair.versionId);
    expect(more).toEqual([]);
    expect(finished).toMatchObject({ id: original!.id, status: 'done', last_error: null });
    expect(requeued).toMatchObject({ status: 'pending', last_error: null });
    expect(requeued!.id).not.toBe(original!.id);
    expect(requeued!.payload).toEqual(queued);

    await deskReads(repair);
    await runNext(repair.versionId);

    expect(wiresSent()).toBe(before + 1);
    const wire = providers.messaging.sent.at(-1)!;
    expect(wire.to.endsWith(repair.successorPhone.slice(-9))).toBe(true);
    expect(wire.body.match(/https:\/\/app\.example\.invalid\/q\/[\w-]+/)?.[0]).toBe(repair.link);
    expect((await rowsOf(repair.versionId)).map((row) => [row.id, row.status, row.last_error])).toEqual([
      [original!.id, 'done', null],
      [requeued!.id, 'done', null],
    ]);
    expect(await holdUp(repair.jobId)).toBe(true);
    const tags = await withBusiness(t.db, business, (scope) =>
      quoteRecoveriesOf(scope, repair.jobId, repair.quoteId),
    );
    expect(tags[0]).toBe(repair.recovery);
  });

  // Intent: the same choice for a replacement another change superseded while the message waited.
  it('sends nothing and does not requeue when the replacement was superseded while the message waited', async () => {
    const repair = await pressedRepair(731);
    await withBusiness(t.db, business, (scope) =>
      rotateJobQuoteLinks(scope, { jobId: repair.jobId, generation: 'someone-else', by: BY }),
    );
    await deskReads(repair);
    const before = wiresSent();
    const [original] = await rowsOf(repair.versionId);

    await runNext(repair.versionId);

    expect(wiresSent()).toBe(before);
    // The run completes its row without making another, rather than ending dead or backing off.
    expect((await rowsOf(repair.versionId)).map((row) => [row.id, row.status, row.last_error])).toEqual([
      [original!.id, 'done', null],
    ]);
    expect(await holdUp(repair.jobId)).toBe(true);
  });
});
