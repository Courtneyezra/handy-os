/**
 * The desk's recovery of a repair's held quote link, through the production call
 * (`resolveDeskException`): the replacement goes to the person the sign-off was handed to, only that
 * send closes the card that was pressed, and a link replaced before the card was raised does not stand
 * in for the recovery. Everyone is invented, on Ofcom's drama numbers.
 */
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { receiveMessage } from '@handy-os/comms';
import { signOffHoldKey, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { blockFinishedNotice, openException, openRepair, signOffHeld } from '@handy-os/desk';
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
  const made = await withBusiness(t.db, business, async (scope) => {
    const manager = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone: drama(),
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
  return { ...made, successorPhone };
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
