/**
 * The landlord's price reminders, run through the worker and the outbound gate: a step is judged
 * against the send it was timed from, so a replacement link sent to the landlord has steps of its own
 * and an earlier send's steps give way. Everyone is invented, on Ofcom's drama numbers.
 */
import { leadCaseOf } from '@handy-os/agents';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { receiveMessage } from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createCaseFile, openRepair } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { addHome, addLandlord, addTenant } from '@handy-os/identity';
import {
  approveOrEditQuote,
  createQuoteLink,
  repairsAwaitingLandlord,
  reviewQuoteScope,
  rotateJobQuoteLinks,
  sendQuoteLinkAgain,
} from '@handy-os/quoting';
import { draftTestQuote } from '@handy-os/quoting/testing';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { leadAgentFor } from './lead-agent';
import { sendLandlordReminder } from './landlord-reminder';
import type { QueueWork } from './queue';

const BY = systemActor('landlord-reminder-test');
const writing = { by: BY, createdFrom: 'staff' as const };
let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
}, 300_000);
afterAll(() => t?.close());

/** A tenant's repair whose price went to the landlord at 10:00 and again, on a new link, at 12:00. */
let serial = 0;

async function priceSentTwice(options: { replacementSent?: boolean } = {}) {
  const n = serial++;
  const phone = `+447700900${780 + n * 2}`;
  const made = await withBusiness(t.db, business, async (scope) => {
    const landlord = await addLandlord(scope, { ...writing, name: 'Robin Example', phone, kind: 'landlord' });
    const home = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address: `${160 + n} Test Road, Beeston, NG9 2AB`,
      tenants: [],
    });
    const tenant = await addTenant(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      propertyId: home.propertyId,
      name: 'Sam Lowe',
      phone: `+447700900${781 + n * 2}`,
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
      requestedByPartyId: landlord.partyId,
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
      customerPartyId: landlord.partyId,
      tenantPartyId: tenancy!.tenantPartyId,
      stage: 'quoted',
      tenantDays: [{ day: '2026-12-20', slot: null }],
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: BY,
      subjectId: jobId,
      payload: { objectiveId, stage: 'quoted' },
      idempotencyKey: `test:job.created:${jobId}`,
      jobId,
    });
    await openRepair(scope, jobId, BY);
    const drafted = await draftTestQuote(scope, jobId, [
      { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
    ]);
    await createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY });
    return { jobId, landlordId: landlord.partyId, ...drafted };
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
      from: phone,
      to: business.businessPhone,
      body: 'Hello.',
      providerMessageId: `SM${randomUUID()}`,
    },
    { now: () => new Date('2026-12-10T09:00:00Z') },
  );
  const send = (at: string) =>
    sendQuoteLinkAgain(t.db, business, {
      providers,
      quoteId: made.quoteId,
      versionId: made.versionId,
      jobId: made.jobId,
      publicSiteOrigin: 'https://app.example.invalid',
      now: new Date(at),
    });
  expect((await send('2026-12-10T10:00:00Z')).outcome).toBe('sent');
  await withBusiness(t.db, business, (scope) =>
    rotateJobQuoteLinks(scope, { jobId: made.jobId, generation: 'second', by: BY }),
  );
  if (options.replacementSent !== false) expect((await send('2026-12-10T12:00:00Z')).outcome).toBe('sent');
  const turns = await t.admin<{ id: string; at: Date }>(
    `select t.id, t.occurred_at as at from turns t join conversations c on c.business_id = t.business_id and c.id = t.conversation_id
       where c.party_id = $1 and t.direction = 'outbound' order by t.occurred_at`,
    [made.landlordId],
  );
  return { ...made, phone, first: turns[0]!, second: turns[1]! };
}

const remind = (
  repair: Awaited<ReturnType<typeof priceSentTwice>>,
  payload: { sentAt: string; anchorTurnId?: string },
  now: string,
) =>
  sendLandlordReminder(
    t.db,
    {
      id: randomUUID(),
      businessId: business.businessId,
      type: 'landlord.price_reminder',
      attempt: 1,
      claim: { assertCurrent: async () => {} },
      payload: {
        jobId: repair.jobId,
        versionId: repair.versionId,
        step: 'two_hours',
        ...payload,
      },
    } as unknown as QueueWork<'landlord.price_reminder'>,
    new Date(now),
    { gate: { providers, now: () => new Date(now) }, publicSiteOrigin: 'https://app.example.invalid' },
  );

describe('the landlord’s price reminders', () => {
  // Intent: the captain's choice that old reminder jobs do not chase a later send: a step queued
  // before steps named their send, timed from the first send, gives way once a replacement went.
  it('sends nothing for a step queued for an earlier send once a replacement has gone', async () => {
    const repair = await priceSentTwice();
    const before = providers.messaging.sent.length;

    const outcome = await remind(repair, { sentAt: repair.first.at.toISOString() }, '2026-12-10T14:30:00Z');

    expect(outcome).toBe('not_due');
    expect(providers.messaging.sent.length).toBe(before);
  });

  it('sends nothing for a step named after the earlier send', async () => {
    const repair = await priceSentTwice();
    const before = providers.messaging.sent.length;

    const outcome = await remind(
      repair,
      { sentAt: repair.first.at.toISOString(), anchorTurnId: repair.first.id },
      '2026-12-10T14:30:00Z',
    );

    expect(outcome).toBe('not_due');
    expect(providers.messaging.sent.length).toBe(before);
  });

  it('sends the step named after the latest send, from that send', async () => {
    const repair = await priceSentTwice();
    const before = providers.messaging.sent.length;
    const payload = { sentAt: repair.second.at.toISOString(), anchorTurnId: repair.second.id };

    expect(await remind(repair, payload, '2026-12-10T14:30:00Z')).toBe('sent');
    expect(providers.messaging.sent.length).toBe(before + 1);
  });
  // Intent: the captain's choice that a reminder gives way to a replacement send. The next-morning steps
  // are the ones the two real sends queued, read back from the queue with their own payload and due time,
  // not a payload built here: the earlier send's step sends nothing and the replacement's step sends once.
  it('keys the queued next-morning step to each send, and only the replacement’s sends', async () => {
    const repair = await priceSentTwice();
    const queued = await t.admin<{ payload: { sentAt: string; anchorTurnId?: string }; run_at: Date }>(
      `select payload, run_at from queue.jobs where business_id = $1 and type = 'landlord.price_reminder'
         and payload->>'jobId' = $2 and payload->>'step' = 'next_morning' order by run_at`,
      [business.businessId, repair.jobId],
    );
    expect(queued.map((row) => row.payload.anchorTurnId)).toEqual([repair.first.id, repair.second.id]);
    expect(queued.map((row) => row.payload.sentAt)).toEqual([
      repair.first.at.toISOString(),
      repair.second.at.toISOString(),
    ]);
    const [earlier, replacement] = queued as [(typeof queued)[number], (typeof queued)[number]];
    const before = providers.messaging.sent.length;

    expect(await remind(repair, earlier.payload, replacement.run_at.toISOString())).toBe('not_due');
    expect(providers.messaging.sent.length).toBe(before);
    expect(await remind(repair, replacement.payload, replacement.run_at.toISOString())).toBe('sent');
    expect(providers.messaging.sent.length).toBe(before + 1);
  });

  // Intent: the captain's choice that a reminder carries the credential of the send it was timed from:
  // once the link is replaced and the replacement has not gone, the old send's step sends nothing.
  it('sends nothing for the earlier send while the replacement link has not gone', async () => {
    const repair = await priceSentTwice({ replacementSent: false });
    const before = providers.messaging.sent.length;
    const payload = { sentAt: repair.first.at.toISOString(), anchorTurnId: repair.first.id };

    expect(await remind(repair, payload, '2026-12-10T14:30:00Z')).toBe('not_due');
    expect(providers.messaging.sent.length).toBe(before);
  });

  // Intent: the captain's choice that a chase is read from the link as it stands, like the reminder:
  // chat treats a landlord as chased only while a reminder could go, not from a retired link's send.
  it('does not count the repair as chased while its replacement link has not gone', async () => {
    const waiting = await priceSentTwice({ replacementSent: false });
    const sent = await priceSentTwice();
    const chased = (repair: typeof waiting) =>
      withBusiness(
        t.db,
        business,
        async (scope) =>
          (await repairsAwaitingLandlord(scope, repair.landlordId, new Date('2026-12-10T14:30:00Z'))).find(
            (r) => r.jobId === repair.jobId,
          )?.chased,
      );

    expect(await chased(waiting)).toBe(false);
    expect(await chased(sent)).toBe(true);
  });

  // Intent: the same choice for a reprice: a version approved and not yet sent is the standing price, so
  // the earlier version's send is no live chase, though the earlier price stays in history.
  it('does not count the repair as chased once a reprice is approved and not yet sent', async () => {
    const repair = await priceSentTwice();
    const chased = () =>
      withBusiness(t.db, business, async (scope) =>
        (await repairsAwaitingLandlord(scope, repair.landlordId, new Date('2026-12-10T14:30:00Z'))).find(
          (r) => r.jobId === repair.jobId,
        ),
      );
    expect((await chased())?.chased).toBe(true);
    const repriced = await approveOrEditQuote(t.db, business, {
      versionId: repair.versionId,
      byPartyId: business.parties.operator,
      edit: { lines: [{ lineKey: 'line_1', minutes: 240 }] },
    });
    expect(repriced.versionId).not.toBe(repair.versionId);

    expect(await chased()).toEqual(expect.objectContaining({ jobId: repair.jobId, chased: false }));
  });

  // Intent: the same choice for a scope the landlord has since amended: the sent version stays approved
  // but prices an older scope, so it is no live chase.
  it('does not count the repair as chased once its sent price no longer covers the scope', async () => {
    const repair = await priceSentTwice();
    const chased = () =>
      withBusiness(t.db, business, async (scope) =>
        (await repairsAwaitingLandlord(scope, repair.landlordId, new Date('2026-12-10T14:30:00Z'))).find(
          (r) => r.jobId === repair.jobId,
        ),
      );
    expect((await chased())?.chased).toBe(true);
    await withBusiness(t.db, business, (scope) =>
      reviewQuoteScope(scope, { jobId: repair.jobId, turnId: randomUUID(), by: systemActor('test') }),
    );

    expect(await chased()).toEqual(expect.objectContaining({ jobId: repair.jobId, chased: false }));
  });
});

describe('the Lead agent’s view of a landlord’s waiting repairs', () => {
  // Intent: the captain's choice that a reply is not a hold on the price. The landlord writes again after
  // the replacement price went; Lead's enrichment forwards the turns the reply being written answers, so
  // the repair still counts as chased, and without them it does not. The replacement is the standing link.
  it('forwards the answered turns, so the replacement send stays chased while the reply is written', async () => {
    const repair = await priceSentTwice();
    const asked = new Date('2026-12-10T12:30:00Z');
    const got = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: repair.phone,
        to: business.businessPhone,
        body: 'Which day is the plumber coming?',
        providerMessageId: `SM${randomUUID()}`,
      },
      { now: () => asked },
    );
    if (got.outcome !== 'recorded') throw new Error(got.outcome);
    // The message is about this repair, as the desk's reading of it records.
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx.update(schema.turns).set({ jobId: repair.jobId }).where(eq(schema.turns.id, got.turnId));
      await appendEvent(scope, {
        type: 'turn.job_attributed',
        actor: BY,
        subjectId: got.turnId,
        payload: { jobId: repair.jobId },
        idempotencyKey: `test:job-of:${got.turnId}`,
        jobId: repair.jobId,
      });
    });
    const [conversation] = await t.admin<{ id: string }>(
      `select id from conversations where business_id = $1 and party_id = $2`,
      [business.businessId, repair.landlordId],
    );
    const { file } = openConversation(
      { personId: repair.landlordId, text: 'Which day is the plumber coming?' },
      { newId: () => randomUUID() },
    );
    await withBusiness(t.db, business, (scope) =>
      createCaseFile(scope, {
        file,
        conversationId: conversation!.id,
        partyId: repair.landlordId,
        jobId: null,
        by: BY,
      }),
    );
    const lead = leadAgentFor(t.db, business, () => new Date('2026-12-10T14:30:00Z'));
    const base = leadCaseOf(file, file.turns[0]!, file.parties[0]!, {
      now: new Date('2026-12-10T14:30:00Z'),
      jobId: null,
    });
    const chasedWith = async (answering: string[]) =>
      (await lead.enrich!(file, { ...base, answering })).landlordRepairs?.find(
        (each) => each.quoteRef === repair.quoteId,
      );

    expect(await chasedWith([got.turnId])).toMatchObject({ quoteRef: repair.quoteId, chased: true });
    expect(await chasedWith([])).toMatchObject({ quoteRef: repair.quoteId, chased: false });
  });
});
