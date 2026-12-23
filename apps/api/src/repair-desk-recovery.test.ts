/**
 * The desk's recovery of a repair's held quote link, through the production call
 * (`resolveDeskException`): the replacement goes to the person the sign-off was handed to, only that
 * send closes the card that was pressed, and a link replaced before the card was raised does not stand
 * in for the recovery. Everyone is invented, on Ofcom's drama numbers.
 */
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { attributeTurnToJob, receiveMessage } from '@handy-os/comms';
import { signOffHoldKey, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { blockFinishedNotice, createCaseFile, openException, openRepair, signOffHeld } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { addHome, addLandlord, revokeRole } from '@handy-os/identity';
import {
  approveOrEditQuote,
  newQuoteLinkToken,
  quoteRecoveriesOf,
  retryApprovedQuoteLink,
  rotateJobQuoteLinks,
} from '@handy-os/quoting';
import { draftTestQuote } from '@handy-os/quoting/testing';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveDeskException } from './actions/exceptions';

const BY = systemActor('repair-desk-recovery-test');
const writing = { by: BY, createdFrom: 'staff' as const };
let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let phoneSerial = 300;
const drama = () => `+447700900${phoneSerial++}`;
const principal = () => ({
  businessId: business.businessId,
  partyId: business.parties.operator,
  roles: ['operator' as const],
});

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
}, 300_000);
afterAll(() => t?.close());

/**
 * A manager's repair with a link made before links were checked, the manager's role revoked, the
 * desk's sign-off card up, and a new manager of the home who has written to the business.
 */
async function aHeldRepair(serial: number, options: { replacedBeforeCard?: boolean } = {}) {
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
      address: `${serial} Recovery Road, Beeston, NG9 2AB`,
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
    { now: () => new Date('2026-12-18T09:00:00Z') },
  );
  if (options.replacedBeforeCard)
    await withBusiness(t.db, business, (scope) =>
      rotateJobQuoteLinks(scope, { jobId: made.jobId, generation: 'older', by: BY }),
    );
  await withBusiness(t.db, business, (scope) =>
    blockFinishedNotice(scope, { jobId: made.jobId, recipientPartyId: made.managerId, by: BY }),
  );
  return { ...made, successorPhone, managerPhone };
}

const deliveryOf = () => ({
  providers,
  publicSiteOrigin: 'https://app.example.invalid',
  now: () => new Date('2026-12-18T10:00:00Z'),
});

const press = (
  repair: Awaited<ReturnType<typeof aHeldRepair>>,
  delivery: ReturnType<typeof deliveryOf> | null = deliveryOf(),
) =>
  resolveDeskException(
    t.db,
    principal(),
    signOffHoldKey(repair.jobId),
    'assigned',
    new Date('2026-12-18T10:00:00Z'),
    undefined,
    undefined,
    delivery ?? undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    repair.successorId,
    'repair',
  );

const cardOpen = (jobId: string) =>
  withBusiness(t.db, business, async (scope) => !!(await openException(scope, signOffHoldKey(jobId))));

describe('the desk recovering a repair’s held link', () => {
  // Intent: the captain's choice that the desk checks and replaces the link, sends the replacement to
  // the verified holder, and closes the card only on that send.
  it('replaces the link, sends it to the new holder alone and closes the card that was pressed', async () => {
    const repair = await aHeldRepair(710);
    expect(await cardOpen(repair.jobId)).toBe(true);
    const before = providers.messaging.sent.length;
    expect(await press(repair)).toEqual({ id: signOffHoldKey(repair.jobId), outcome: 'resolved' });
    const wires = providers.messaging.sent.slice(before);
    expect(wires.length).toBeGreaterThan(0);
    for (const wire of wires) expect(wire.to.endsWith(repair.successorPhone.slice(-9))).toBe(true);
    expect(await cardOpen(repair.jobId)).toBe(false);
  });

  // Intent: "close only after the matching send": a refused send leaves the card up for a second press.
  it('keeps the card up when the replacement send is refused', async () => {
    const repair = await aHeldRepair(711);
    providers.messaging.failNext('whatsapp', repair.successorPhone, 63016);
    providers.messaging.failNext('sms', repair.successorPhone, 63016);
    providers.email.failNext(repair.successorPhone);
    const before = providers.messaging.sent.length;
    await expect(press(repair)).rejects.toMatchObject({ status: 502, code: 'send_failed' });
    expect(providers.messaging.sent.length).toBe(before);
    expect(await cardOpen(repair.jobId)).toBe(true);
  });

  // Intent: "return a non-success result if required delivery could not occur": with nothing to send
  // the replacement by, the press says so and the card stays up.
  it('says delivery is not configured and keeps the card up when the replacement cannot be sent', async () => {
    const repair = await aHeldRepair(712);
    await expect(press(repair, null)).rejects.toMatchObject({
      status: 503,
      code: 'delivery_not_configured',
    });
    expect(await cardOpen(repair.jobId)).toBe(true);
  });

  // Intent: the captain's choice to match every retry to the verified link and recheck replacements:
  // once another change replaced the link a refused press had made, a second press makes and sends a
  // new matched replacement, and closes the card on that send alone.
  it('makes a new matched replacement when a second press finds the link replaced since', async () => {
    const repair = await aHeldRepair(713);
    await expect(press(repair, null)).rejects.toMatchObject({ code: 'delivery_not_configured' });
    await withBusiness(t.db, business, (scope) =>
      rotateJobQuoteLinks(scope, { jobId: repair.jobId, generation: 'someone-else', by: BY }),
    );
    const before = providers.messaging.sent.length;

    expect(await press(repair)).toEqual({ id: signOffHoldKey(repair.jobId), outcome: 'resolved' });

    const wires = providers.messaging.sent.slice(before);
    expect(wires.length).toBeGreaterThan(0);
    for (const wire of wires) expect(wire.to.endsWith(repair.successorPhone.slice(-9))).toBe(true);
    expect(await cardOpen(repair.jobId)).toBe(false);
  });

  // Intent: the same choice for a queued retry: a retry carrying a press's tag sends nothing once
  // another rotation has replaced the link that press verified.
  it('sends nothing from a retry of a press whose replacement was superseded', async () => {
    const repair = await aHeldRepair(716);
    const recovery = `${(await withBusiness(t.db, business, (scope) => openException(scope, signOffHoldKey(repair.jobId))))!.id}:repair`;
    await withBusiness(t.db, business, (scope) =>
      rotateJobQuoteLinks(scope, { jobId: repair.jobId, generation: 'verified', by: BY, recovery }),
    );
    await withBusiness(t.db, business, (scope) =>
      rotateJobQuoteLinks(scope, { jobId: repair.jobId, generation: 'someone-else', by: BY }),
    );
    const before = providers.messaging.sent.length;

    const outcome = await retryApprovedQuoteLink(t.db, business, {
      providers,
      publicSiteOrigin: 'https://app.example.invalid',
      now: new Date('2026-12-18T10:00:00Z'),
      jobId: repair.jobId,
      quoteId: repair.quoteId,
      versionId: repair.versionId,
      again: true,
      toPartyId: repair.successorId,
      recovery,
    });

    expect(outcome).toBe('not_sendable');
    expect(providers.messaging.sent.length).toBe(before);
  });
  // Intent: the same choice for a fresh verified press: it makes a replacement under a tag of its own,
  // so an attempt queued by the earlier press cannot adopt the link the new press checked.
  it('refuses a retry of an earlier press once a new press has made its own replacement', async () => {
    const repair = await aHeldRepair(717);
    const earlier = `${(await withBusiness(t.db, business, (scope) => openException(scope, signOffHoldKey(repair.jobId))))!.id}:repair`;
    await expect(press(repair, null)).rejects.toMatchObject({ code: 'delivery_not_configured' });
    await withBusiness(t.db, business, (scope) =>
      rotateJobQuoteLinks(scope, { jobId: repair.jobId, generation: 'someone-else', by: BY }),
    );
    expect(await press(repair)).toEqual({ id: signOffHoldKey(repair.jobId), outcome: 'resolved' });
    const tags = await withBusiness(t.db, business, (scope) =>
      quoteRecoveriesOf(scope, repair.jobId, repair.quoteId),
    );
    expect(tags[0]).toMatch(new RegExp(`^${earlier}#\\d+$`));
    const before = providers.messaging.sent.length;

    const outcome = await retryApprovedQuoteLink(t.db, business, {
      providers,
      publicSiteOrigin: 'https://app.example.invalid',
      now: new Date('2026-12-18T10:00:00Z'),
      jobId: repair.jobId,
      quoteId: repair.quoteId,
      versionId: repair.versionId,
      again: true,
      toPartyId: repair.successorId,
      recovery: earlier,
    });

    expect(outcome).toBe('not_sendable');
    expect(providers.messaging.sent.length).toBe(before);
  });

  // Intent: "close only after the matching send": after a refused send the hand-off already stands, but
  // a plain clearing of the card is not that send and leaves it up.
  it('does not close the card by clearing it while its replacement has not gone', async () => {
    const repair = await aHeldRepair(714);
    providers.messaging.failNext('whatsapp', repair.successorPhone, 63016);
    providers.messaging.failNext('sms', repair.successorPhone, 63016);
    providers.email.failNext(repair.successorPhone);
    await expect(press(repair)).rejects.toMatchObject({ code: 'send_failed' });
    expect(await withBusiness(t.db, business, (scope) => signOffHeld(scope, repair.jobId))).toBe(true);

    await expect(
      resolveDeskException(
        t.db,
        principal(),
        signOffHoldKey(repair.jobId),
        'cleared',
        new Date('2026-12-18T10:05:00Z'),
        'The payer holds the home again.',
      ),
    ).rejects.toMatchObject({ status: 400, code: 'bad_request' });

    expect(await cardOpen(repair.jobId)).toBe(true);
  });
  // Intent: "close only after the matching send": a rotation by someone else after the refused send
  // does not satisfy the press, so clearing the card still leaves it up.
  it('does not close the card by clearing it after another change replaced the link', async () => {
    const repair = await aHeldRepair(715);
    providers.messaging.failNext('whatsapp', repair.successorPhone, 63016);
    providers.messaging.failNext('sms', repair.successorPhone, 63016);
    providers.email.failNext(repair.successorPhone);
    await expect(press(repair)).rejects.toMatchObject({ code: 'send_failed' });
    await withBusiness(t.db, business, (scope) =>
      rotateJobQuoteLinks(scope, { jobId: repair.jobId, generation: 'someone-else', by: BY }),
    );

    await expect(
      resolveDeskException(
        t.db,
        principal(),
        signOffHoldKey(repair.jobId),
        'cleared',
        new Date('2026-12-18T10:05:00Z'),
        'The payer holds the home again.',
      ),
    ).rejects.toMatchObject({ status: 400, code: 'bad_request' });

    expect(await cardOpen(repair.jobId)).toBe(true);
  });
});

/**
 * The payer on record writes about the job and the desk has not read it: input the existing rule counts
 * (`hasPendingQuoteInput`), where a message from the new holder alone would not.
 */
async function payerWritesUnread(repair: Awaited<ReturnType<typeof aHeldRepair>>) {
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: repair.managerPhone,
      to: business.businessPhone,
      body: 'Does that price include the parts?',
      providerMessageId: `SM${randomUUID()}`,
    },
    { now: () => new Date('2026-12-18T09:30:00Z') },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  await withBusiness(t.db, business, (scope) =>
    attributeTurnToJob(scope, { turnId: arrived.turnId, jobId: repair.jobId, by: BY }),
  );
  return arrived;
}

/** The desk reads that message: a case file on the job, handled by the service, as a reply would leave it. */
async function deskReads(
  repair: Awaited<ReturnType<typeof aHeldRepair>>,
  arrived: { turnId: string; conversationId: string; partyId: string },
) {
  const { file } = openConversation(
    { personId: arrived.partyId, text: 'Does that price include the parts?' },
    { newId: () => randomUUID(), now: () => new Date('2026-12-18T09:45:00Z') },
  );
  file.turns[0]!.id = arrived.turnId;
  file.turns[0]!.handledBy = 'service';
  await withBusiness(t.db, business, (scope) =>
    createCaseFile(scope, {
      file,
      conversationId: arrived.conversationId,
      partyId: arrived.partyId,
      jobId: repair.jobId,
      by: BY,
    }),
  );
}

/** Everything either fake transport has taken, so "nothing went" covers email as well as messaging. */
const wiresSent = () => providers.messaging.sent.length + providers.email.sent.length;

/** The replacement link as the quote's row holds it now: the address the verified send must carry. */
const linkOf = async (repair: Awaited<ReturnType<typeof aHeldRepair>>) => {
  const [row] = await t.admin<{ token: string }>(
    'select token from quote_links where business_id = $1 and quote_id = $2',
    [business.businessId, repair.quoteId],
  );
  return `https://app.example.invalid/q/${row!.token}`;
};

const queuedFor = (repair: Awaited<ReturnType<typeof aHeldRepair>>) =>
  t.admin<{ payload: Record<string, unknown> }>(
    `select payload from queue.jobs where business_id = $1 and type = 'quote.send_link' and status = 'pending'
      and payload->>'versionId' = $2 order by run_at, id`,
    [business.businessId, repair.versionId],
  );

const pendingRetry = (
  _repair: Awaited<ReturnType<typeof aHeldRepair>>,
  payload: Record<string, unknown>,
  at: string,
) =>
  retryApprovedQuoteLink(t.db, business, {
    ...(payload as { jobId: string; quoteId: string; versionId: string }),
    providers,
    publicSiteOrigin: 'https://app.example.invalid',
    now: new Date(at),
  });

describe('the desk’s replacement while the payer’s message is unread', () => {
  // Intent: the captain's choice to match every retry to the verified link and close only after the
  // matching send. The queued retry of a press held by unread input keeps the replacement and the
  // holder, and the card closes only on a desk close once that exact replacement has gone.
  it('holds the press, keeps its replacement and recipient on every requeue, and closes only after the matching send', async () => {
    const repair = await aHeldRepair(720);
    const arrived = await payerWritesUnread(repair);
    const before = wiresSent();

    await expect(press(repair)).rejects.toMatchObject({ status: 502, code: 'send_failed' });
    // The link the press verified, read before any replay can touch the quote's row.
    const link = await linkOf(repair);
    expect(wiresSent()).toBe(before);
    expect(await cardOpen(repair.jobId)).toBe(true);
    const [queued] = await queuedFor(repair);
    const tags = await withBusiness(t.db, business, (scope) =>
      quoteRecoveriesOf(scope, repair.jobId, repair.quoteId),
    );
    expect(queued!.payload).toMatchObject({
      again: true,
      toPartyId: repair.successorId,
      recovery: tags[0],
      jobId: repair.jobId,
      versionId: repair.versionId,
    });

    // Running the queued payload through the retry service the worker calls, while the message is still
    // unread: nothing goes, and the requeued payload is the same.
    expect(await pendingRetry(repair, queued!.payload, '2026-12-18T11:00:00Z')).toBe('unread');
    expect(wiresSent()).toBe(before);
    const requeued = await queuedFor(repair);
    expect(requeued).toHaveLength(2);
    expect(requeued[1]!.payload).toEqual(queued!.payload);
    expect(await cardOpen(repair.jobId)).toBe(true);

    // A desk close does not end the hold before the replacement has gone.
    await expect(
      resolveDeskException(
        t.db,
        principal(),
        signOffHoldKey(repair.jobId),
        'cleared',
        new Date('2026-12-18T11:05:00Z'),
        'Closed by hand.',
      ),
    ).rejects.toMatchObject({ status: 400, code: 'bad_request' });
    expect(await cardOpen(repair.jobId)).toBe(true);

    await deskReads(repair, arrived);
    expect(await pendingRetry(repair, requeued[1]!.payload, '2026-12-18T12:00:00Z')).toBe('sent');
    // Exactly one message carries the verified replacement, to the successor; nothing else went.
    expect(wiresSent()).toBe(before + 1);
    const [wire] = providers.messaging.sent.slice(-1);
    expect(wire!.to.endsWith(repair.successorPhone.slice(-9))).toBe(true);
    // The whole address in the words, not a prefix of a longer one.
    expect(wire!.body.match(/https:\/\/app\.example\.invalid\/q\/[\w-]+/)?.[0]).toBe(link);
    // The retry service closes only quote-wait and failed-message cards, never the sign-off hold.
    expect(await cardOpen(repair.jobId)).toBe(true);

    await resolveDeskException(
      t.db,
      principal(),
      signOffHoldKey(repair.jobId),
      'cleared',
      new Date('2026-12-18T12:05:00Z'),
      'The replacement went.',
    );
    expect(await cardOpen(repair.jobId)).toBe(false);
  });

  // Intent: the same choice for a retry whose replacement another change superseded while the message
  // waited: once the message is read, replaying the queued payload sends nothing and the card stays up.
  it('sends nothing and leaves the card up when the replacement was superseded while the message waited', async () => {
    const repair = await aHeldRepair(721);
    const arrived = await payerWritesUnread(repair);
    await expect(press(repair)).rejects.toMatchObject({ code: 'send_failed' });
    const [queued] = await queuedFor(repair);
    await withBusiness(t.db, business, (scope) =>
      rotateJobQuoteLinks(scope, { jobId: repair.jobId, generation: 'someone-else', by: BY }),
    );
    await deskReads(repair, arrived);
    const before = wiresSent();

    expect(await pendingRetry(repair, queued!.payload, '2026-12-18T12:00:00Z')).toBe('not_sendable');

    expect(wiresSent()).toBe(before);
    await expect(
      resolveDeskException(
        t.db,
        principal(),
        signOffHoldKey(repair.jobId),
        'cleared',
        new Date('2026-12-18T12:05:00Z'),
        'Closed by hand.',
      ),
    ).rejects.toMatchObject({ status: 400, code: 'bad_request' });
    expect(await cardOpen(repair.jobId)).toBe(true);
  });
});
