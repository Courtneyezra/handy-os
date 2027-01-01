/**
 * Intent: HAO-1113's outreach prep skill (piece 7) and the captain's direction that the agent does
 * outreach itself, messaging included, and a person gets a call only once the prospect's stage is
 * ready. The three journeys he ticked on HAO-1128: win back past customers, a partner such as a
 * letting agent, and a customer referring a friend. The adverse cases are the ones that would annoy
 * someone or flood a person's seat: a customer who stopped us, one who is already booking, a past
 * customer's reply (an ordinary enquiry, never a call), a mailshot, a founder who set a tool to never,
 * and the switch that keeps the whole clock off. Every day count and line is typed here, not read from the code.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { demoteAction, listOpenExceptions, readClockActions } from '@handy-os/desk';
import { liftOptOut, recordOptOut } from '@handy-os/identity';
import { addProspect, setOutreachEnabled, startProspect } from '@handy-os/orchestration';
import { and, eq, ne } from 'drizzle-orm';
import { runOutreach } from './outreach';

const DAY = 24 * 60 * 60_000;
const BY = systemActor('test');
const DONE_AT = new Date('2027-01-11T10:00:00Z');
/** Her last job ended 200 days before this: inside the win-back window of 180 to 730 days. */
const NOW = new Date(DONE_AT.getTime() + 200 * DAY);
const day = (n: number) => new Date(NOW.getTime() + n * DAY);

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;

beforeEach(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  // The seeded customer's job is done at DONE_AT; she has stopped marketing in the seed, so the tests
  // start with that lifted, and the one about a stop puts it back.
  await withBusiness(t.db, business, async (scope) => {
    await liftOptOut(scope, { consentId: business.consentId, by: BY, at: DONE_AT });
    await scope.tx.update(schema.jobs).set({ stage: 'done' }).where(eq(schema.jobs.id, business.jobId));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: BY,
      subjectId: business.jobId,
      jobId: business.jobId,
      payload: { from: 'scheduled', to: 'done' },
      idempotencyKey: `test:outreach:done:${business.jobId}`,
      occurredAt: DONE_AT,
    });
    // The seed also holds a second, live enquiry of hers: she is a past customer only once it is off the books.
    for (const other of await scope.tx
      .select({ id: schema.jobs.id })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), ne(schema.jobs.id, business.jobId)))) {
      await scope.tx.update(schema.jobs).set({ stage: 'cancelled' }).where(eq(schema.jobs.id, other.id));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: BY,
        subjectId: other.id,
        jobId: other.id,
        payload: { from: 'enquiry', to: 'cancelled' },
        idempotencyKey: `test:outreach:cancelled:${other.id}`,
        occurredAt: DONE_AT,
      });
    }
  });
});
afterEach(() => t.close());

const on = () => withBusiness(t.db, business, (scope) => setOutreachEnabled(scope, true, BY));
const run = (now: Date) =>
  runOutreach(t.db, business, { gate: { providers } }, { now }).then(
    ({ taken, messaged, handedOver, closed, failed }) => ({ taken, messaged, handedOver, closed, failed }),
  );
const nothing = { taken: 0, messaged: 0, handedOver: 0, closed: 0, failed: 0 };
const mails = () => providers.email.sent;
const outreachEvents = (partyId: string) =>
  t.admin<{ type: string; actor: string; payload: Record<string, unknown> }>(
    `select type, actor, payload from events where business_id = $1 and subject_id = $2 and type like 'outreach.%' order by seq`,
    [business.businessId, partyId],
  );
const openCards = () => withBusiness(t.db, business, (scope) => listOpenExceptions(scope));

/** The prospect writes back by email, in the conversation the gate opened when we wrote to them. */
async function writesBack(partyId: string, at: Date, body = 'Yes please, ring me') {
  await withBusiness(t.db, business, async (scope) => {
    const [conversation] = await scope.tx
      .select({ id: schema.conversations.id })
      .from(schema.conversations)
      .where(
        and(eq(schema.conversations.businessId, scope.businessId), eq(schema.conversations.partyId, partyId)),
      );
    const turnId = randomUUID();
    await scope.tx.insert(schema.turns).values({
      id: turnId,
      businessId: scope.businessId,
      conversationId: conversation!.id,
      direction: 'inbound',
      channel: 'email',
      status: 'received',
      body,
      retentionClass: 'conversation',
      occurredAt: at,
    });
    await appendEvent(scope, {
      type: 'turn.recorded',
      actor: partyActor(partyId),
      subjectId: turnId,
      payload: {
        conversationId: conversation!.id,
        direction: 'inbound',
        channel: 'email',
        candidateJobIds: [],
        scopeReadersRequired: false,
      },
      idempotencyKey: `test:outreach:reply:${turnId}`,
      occurredAt: at,
    });
  });
}

describe('the switch', () => {
  it('keeps the whole clock off until the business switches outreach on', async () => {
    expect(await run(NOW)).toEqual(nothing);
    expect(mails()).toEqual([]);
    expect(await outreachEvents(business.parties.customer)).toEqual([]);
  });
});

describe('winning back a past customer', () => {
  it('takes up a customer whose last job ended 200 days ago, emails her once and follows up once after 5 quiet days', async () => {
    await on();
    expect(await run(NOW)).toEqual({ ...nothing, taken: 1, messaged: 1 });
    expect(mails().map((mail) => mail.to)).toEqual([business.customerEmail]);
    expect(mails()[0]!.subject).toBe('Handy Services: anything around the house?');
    expect(mails()[0]!.text).toContain("It's been a while since we did your job.");

    // Nothing more goes in the first five days, however often the clock runs.
    expect(await run(day(4))).toEqual(nothing);
    expect(await run(day(5))).toEqual({ ...nothing, messaged: 1 });
    expect(mails().map((mail) => mail.subject)).toEqual([
      'Handy Services: anything around the house?',
      'Handy Services: just checking in',
    ]);

    // Seven days after the follow-up the file closes, and nothing is sent again.
    expect(await run(day(11))).toEqual(nothing);
    expect(await run(day(12))).toEqual({ ...nothing, closed: 1 });
    expect(await run(day(40))).toEqual(nothing);
    expect(mails()).toHaveLength(2);
    expect((await outreachEvents(business.parties.customer)).map((e) => [e.type, e.payload])).toEqual([
      ['outreach.prospect_added', { kind: 'win_back' }],
      ['outreach.decided', { decision: 'message_approved', step: 1 }],
      ['outreach.messaged', { step: 1 }],
      ['outreach.decided', { decision: 'message_approved', step: 2 }],
      ['outreach.messaged', { step: 2 }],
      ['outreach.closed', { reason: 'no_reply' }],
    ]);
  });

  it('answers her reply with the desk, not a person: no call card is raised for a past customer', async () => {
    await on();
    await run(NOW);
    await writesBack(business.parties.customer, day(1));
    expect(await run(day(2))).toEqual(nothing);
    expect(await run(day(30))).toEqual(nothing);
    expect(await openCards()).toEqual([]);
    expect(mails()).toHaveLength(1);
  });

  it('closes her file as won once she opens a job, and sends her no follow-up', async () => {
    await on();
    await run(NOW);
    await withBusiness(t.db, business, async (scope) => {
      const [past] = await scope.tx
        .select({ objectiveId: schema.jobs.objectiveId })
        .from(schema.jobs)
        .where(eq(schema.jobs.id, business.jobId));
      const jobId = randomUUID();
      await scope.tx.insert(schema.jobs).values({
        id: jobId,
        businessId: scope.businessId,
        objectiveId: past!.objectiveId,
        customerPartyId: business.parties.customer,
        stage: 'enquiry',
        createdAt: day(2),
      });
      await appendEvent(scope, {
        type: 'job.created',
        actor: BY,
        subjectId: jobId,
        jobId,
        payload: { objectiveId: past!.objectiveId, stage: 'enquiry' },
        idempotencyKey: `test:outreach:won:${jobId}`,
        occurredAt: day(2),
      });
    });
    expect(await run(day(5))).toEqual({ ...nothing, closed: 1 });
    expect(mails()).toHaveLength(1);
    expect((await outreachEvents(business.parties.customer)).at(-1)).toMatchObject({
      type: 'outreach.closed',
      payload: { reason: 'won' },
    });
  });

  it('leaves alone a customer whose job ended 30 days ago and one whose job ended 800 days ago', async () => {
    await on();
    expect(await run(new Date(DONE_AT.getTime() + 30 * DAY))).toEqual(nothing);
    expect(await run(new Date(DONE_AT.getTime() + 800 * DAY))).toEqual(nothing);
    expect(mails()).toEqual([]);
  });

  it('never writes to someone who stopped us: the file closes as stopped and nothing is sent', async () => {
    await on();
    await withBusiness(t.db, business, (scope) =>
      recordOptOut(scope, {
        identifierId: business.customerPhoneIdentifierId,
        partyId: business.parties.customer,
        scope: 'marketing',
        by: BY,
      }),
    );
    expect(await run(NOW)).toEqual({ ...nothing, taken: 1, closed: 1 });
    expect(mails()).toEqual([]);
    expect((await outreachEvents(business.parties.customer)).at(-1)).toMatchObject({
      type: 'outreach.closed',
      payload: { reason: 'stopped' },
    });
  });

  it('takes up no one new once the day has had five, so outreach is never a mailshot', async () => {
    await on();
    const others = [
      business.parties.owner,
      business.parties.admin,
      business.parties.operator,
      business.parties.contractor,
      business.parties.vatContractor,
    ];
    await withBusiness(t.db, business, async (scope) => {
      for (const partyId of others)
        await startProspect(scope, {
          partyId,
          kind: 'partner',
          by: systemActor('outreach'),
          at: new Date(NOW.getTime() - 60 * 60_000),
        });
    });
    const pass = await run(NOW);
    expect(pass.taken).toBe(0);
    expect(await outreachEvents(business.parties.customer)).toEqual([]);
  });

  it('stands down when the founder sets a tool to never', async () => {
    await on();
    await withBusiness(t.db, business, (scope) =>
      demoteAction(scope, { action: 'message_prospect', segment: null, by: BY, at: NOW }),
    );
    expect(await run(NOW)).toEqual({ ...nothing, taken: 1 });
    expect(mails()).toEqual([]);
    // Each later visit finds the same message withheld and records it once.
    await run(day(1));
    expect((await outreachEvents(business.parties.customer)).map((e) => [e.type, e.payload])).toEqual([
      ['outreach.prospect_added', { kind: 'win_back' }],
      ['outreach.decided', { decision: 'message_withheld', step: 1 }],
    ]);
  });
});

// Ten days after her job the seeded customer is no past customer yet, so only the prospects named below are in play.
const EARLY = new Date(DONE_AT.getTime() + 10 * DAY);
const early = (n: number) => new Date(EARLY.getTime() + n * DAY);

describe('a partner such as a letting agent', () => {
  const ben = partyActor('00000000-0000-4000-8000-0000000000b1');

  async function named() {
    const answer = await withBusiness(t.db, business, (scope) =>
      addProspect(
        scope,
        { kind: 'partner', name: 'Priya Nair', email: 'Priya@Nair-Lettings.example.invalid' },
        ben,
        EARLY,
      ),
    );
    if (!answer.ok) throw new Error(`refused: ${answer.refusal}`);
    return answer.partyId;
  }

  it('raises no call for a reply that asks for examples by email, and one when she then asks to be rung (HAO-1815)', async () => {
    await on();
    const partyId = await named();
    expect(await run(EARLY)).toEqual({ ...nothing, messaged: 1 });
    await writesBack(partyId, early(1), 'Interesting, could you send some examples of your work by email?');
    expect(await run(early(1))).toEqual(nothing);
    expect(await openCards()).toEqual([]);
    await writesBack(partyId, early(2), 'Actually, please give me a call on Thursday.');
    expect(await run(early(2))).toEqual({ ...nothing, handedOver: 1 });
    expect(await openCards()).toHaveLength(1);
  });

  it('is emailed by the agent, and a person is asked only once she answers', async () => {
    await on();
    const partyId = await named();
    expect(await run(EARLY)).toEqual({ ...nothing, messaged: 1 });
    expect(mails().map((mail) => [mail.to, mail.subject])).toEqual([
      ['priya@nair-lettings.example.invalid', 'Handy Services: repairs for your properties'],
    ]);
    expect(mails()[0]!.text.startsWith("Hi Priya, it's Handy Services.")).toBe(true);
    // Until she writes back, no person is asked anything.
    expect(await run(early(1))).toEqual(nothing);
    expect(await openCards()).toEqual([]);

    await writesBack(partyId, early(2));
    expect(await run(early(2))).toEqual({ ...nothing, handedOver: 1 });
    const cards = await openCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      kind: 'held',
      reason: 'outreach_call_ready',
      context: { prospectPartyId: partyId },
    });
    // The card is raised once however often the clock runs, and no follow-up goes to someone who answered.
    expect(await run(early(3))).toEqual(nothing);
    expect(await run(early(20))).toEqual(nothing);
    expect(await openCards()).toHaveLength(1);
    expect(mails()).toHaveLength(1);
  });

  it('sits in the decision record as the outreach skill with a reason for each of its actions', async () => {
    await on();
    const partyId = await named();
    await run(EARLY);
    await writesBack(partyId, early(2));
    await run(early(2));
    const actions = await withBusiness(t.db, business, (scope) =>
      readClockActions(scope, { from: EARLY, to: early(3) }),
    );
    expect(actions.filter((a) => a.skill === 'outreach_prep').map((a) => [a.type, a.reason])).toEqual([
      ['outreach.messaged', 'prospect_messaged'],
      ['outreach.call_handed', 'prospect_ready'],
    ]);
  });

  it('is refused for an address the business already holds, a bad address and a referral with no customer behind it', async () => {
    const add = (request: Parameters<typeof addProspect>[1]) =>
      withBusiness(t.db, business, (scope) => addProspect(scope, request, ben, EARLY));
    expect(await add({ kind: 'partner', name: 'Priya', email: business.customerEmail })).toEqual({
      ok: false,
      refusal: 'already_known',
    });
    expect((await outreachEvents(business.parties.customer)).map((e) => [e.type, e.payload])).toEqual([
      ['outreach.decided', { decision: 'duplicate_refused' }],
    ]);
    expect(await add({ kind: 'partner', name: 'Priya', email: 'not an address' })).toEqual({
      ok: false,
      refusal: 'bad_email',
    });
    expect(await add({ kind: 'referral', name: 'Sam', email: 'sam@friends.example.invalid' })).toEqual({
      ok: false,
      refusal: 'referrer_needed',
    });
    expect(
      await add({
        kind: 'referral',
        name: 'Sam',
        email: 'sam@friends.example.invalid',
        referredByPartyId: randomUUID(),
      }),
    ).toEqual({ ok: false, refusal: 'referrer_unknown' });
  });
});

describe('a customer referring a friend', () => {
  it('emails the friend in the referral’s own words and rings them only once they answer', async () => {
    await on();
    const answer = await withBusiness(t.db, business, (scope) =>
      addProspect(
        scope,
        {
          kind: 'referral',
          name: 'Sam Okafor',
          email: 'sam@friends.example.invalid',
          referredByPartyId: business.parties.customer,
        },
        partyActor('00000000-0000-4000-8000-0000000000b1'),
        EARLY,
      ),
    );
    if (!answer.ok) throw new Error(`refused: ${answer.refusal}`);
    expect(await run(EARLY)).toEqual({ ...nothing, messaged: 1 });
    expect(mails()[0]!.subject).toBe('Handy Services: a friend suggested us');
    expect((await outreachEvents(answer.partyId))[0]).toMatchObject({
      type: 'outreach.prospect_added',
      payload: { kind: 'referral', referredByPartyId: business.parties.customer },
    });
    expect(await openCards()).toEqual([]);

    await writesBack(answer.partyId, early(1));
    expect(await run(early(1))).toEqual({ ...nothing, handedOver: 1 });
    expect((await openCards())[0]).toMatchObject({ kind: 'held', reason: 'outreach_call_ready' });
  });
});
