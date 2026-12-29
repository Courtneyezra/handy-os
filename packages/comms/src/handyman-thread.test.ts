import { openMaskedSession } from './masked-sessions';
import { customerInputSequence } from './inbound-currentness';
/**
 * The assigned handyman messaging the customer through the business number.
 *
 * Fakes only: the embedded database, invented people, Ofcom drama numbers, `.invalid` mail, and the
 * in-memory providers. Nothing here reaches a network or a model.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentActor, inboundHoldingBody, partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openEnquiryJob, raiseComplaintWithHandyman } from '@handy-os/desk';
import { addIdentifier, assignRole, createParty } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import { conversationControl } from './conversations';
import {
  HANDYMAN_MESSAGE_TEMPLATES,
  HANDYMAN_PHOTO_REQUEST,
  HANDYMAN_THREAD_BANNER,
  complaintAnswered,
  readHandymanThread,
  sendHandymanMessage,
} from './handyman-thread';
import { deliveryReported, sendMessage } from './gate';
import { setMaskedNumber } from './masked-numbers';
import { openJobMaskedSession } from './masked-relay';
import { closeMaskedSession } from './masked-sessions';
import { receiveMessage } from './inbound';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
import { setTestSetting } from './test-settings';

const TEST = systemActor('test');
const DAY = 24 * 60 * 60 * 1000;

let t: TestDatabase;
let seeded: SeededBusinesses;
let providers: FakeProviders;
/** Just after the seed, so the seeded customer's WhatsApp window is open. */
let openedAt = new Date();

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  openedAt = new Date();
  providers = createFakeProviders();
});
afterAll(() => t.close());

const business = () => seeded.first;
const contractor = () => business().parties.contractor;
const approver = () => partyActor(contractor());
const shutAt = () => new Date(openedAt.getTime() + DAY + 60 * 60 * 1000);

let serial = 700;
const mobile = () => `+447700900${serial++}`;
const landline = () => `+441632960${serial++}`;
/** The masked pool's one number in these tests: a drama-range mobile, never a person's. */
const POOL = '+447700900999';

const wiresTo = (to: string) => providers.messaging.sent.filter((message) => message.to === to);
const emailTo = (to: string) => providers.email.sent.filter((message) => message.to === to);

async function send(
  input: {
    jobId: string;
    text?: string;
    preset?: 'on_my_way' | 'running_late' | 'arrived' | 'need_access' | 'ask_for_photos';
    idempotencyKey?: string;
    contractorPartyId?: string;
    answersComplaint?: string;
  },
  now = openedAt,
  side: SeededBusiness = business(),
) {
  return sendHandymanMessage(
    t.db,
    side,
    {
      jobId: input.jobId,
      contractorPartyId: input.contractorPartyId ?? contractor(),
      ...(input.text !== undefined ? { text: input.text } : {}),
      ...(input.preset !== undefined ? { preset: input.preset } : {}),
      ...(input.answersComplaint !== undefined ? { answersComplaint: input.answersComplaint } : {}),
      idempotencyKey: input.idempotencyKey ?? `test:${randomUUID()}`,
    },
    { providers, now: () => now },
  );
}

/** A customer of a fresh job this handyman holds, with only the addresses given. No WhatsApp history. */
async function assignedCustomer(addresses: Array<{ kind: 'phone_e164' | 'email'; value: string }>) {
  return withBusiness(t.db, business(), async (scope) => {
    const partyId = await createParty(scope, { displayName: 'Test Person', createdFrom: 'staff', by: TEST });
    for (const address of addresses)
      await addIdentifier(scope, { partyId, address, source: 'staff', by: TEST });
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: partyId, by: TEST });
    const assignmentId = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id: assignmentId,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: contractor(),
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: TEST,
      subjectId: assignmentId,
      payload: { jobId, contractorPartyId: contractor(), role: 'lead' },
      idempotencyKey: `test:assignment:${assignmentId}`,
      jobId,
    });
    return { partyId, jobId };
  });
}

const turnCount = async (conversationId: string) =>
  (
    await t.admin<{ n: number }>(`select count(*)::int as n from turns where conversation_id = $1`, [
      conversationId,
    ])
  )[0]!.n;

describe("the assigned handyman's message", () => {
  it('goes through the business number while WhatsApp is open, as himself, and is kept on the job', async () => {
    const before = await turnCount(business().conversationId);
    const result = await send({ jobId: business().jobId, text: 'Morning, the isolator is under the sink.' });
    expect(result).toMatchObject({
      outcome: 'sent',
      channel: 'whatsapp',
      fellBackToSms: false,
      body: 'Morning, the isolator is under the sink.',
    });
    if (result.outcome !== 'sent') return;
    const wire = wiresTo(business().customerPhone).at(-1);
    expect(wire).toMatchObject({
      channel: 'whatsapp',
      from: business().businessPhone,
      to: business().customerPhone,
      body: 'Morning, the isolator is under the sink.',
    });
    expect(wire && 'template' in wire ? wire.template : undefined).toBeUndefined();
    expect(JSON.stringify(wire)).not.toContain(business().contractorPhone);
    expect(JSON.stringify(result)).not.toContain(business().contractorPhone);
    expect(JSON.stringify(result)).not.toContain(business().customerPhone);

    const [turn] = await t.admin<{ approver: string; channel: string; status: string }>(
      `select approver, channel, status from turns where id = $1`,
      [result.turnId],
    );
    expect(turn).toEqual({ approver: approver(), channel: 'whatsapp', status: 'sent' });
    const events = await t.admin<{ type: string; actor: string; job_id: string }>(
      `select type, actor, job_id from events where subject_id = $1 order by seq`,
      [result.turnId],
    );
    expect(events.map((event) => event.type)).toEqual(['turn.recorded', 'turn.sent']);
    expect(events.every((event) => event.actor === approver() && event.job_id === business().jobId)).toBe(
      true,
    );
    expect(await turnCount(business().conversationId)).toBe(before + 1);

    const held = await withBusiness(t.db, business(), (scope) =>
      conversationControl(scope, business().conversationId),
    );
    expect(held.control).not.toBe('human');
    const desk = await sendMessage(
      t.db,
      business(),
      {
        preparedThrough: await withBusiness(t.db, business(), (scope) =>
          customerInputSequence(scope, business().parties.customer),
        ),
        sender: 'agent.desk',
        approver: agentActor('desk'),
        runId: 'run_after_handyman',
        toPartyId: business().parties.customer,
        body: 'Thanks, we have that.',
        idempotencyKey: `test:${randomUUID()}`,
      },
      { providers, now: () => openedAt },
    );
    expect(desk.outcome).toBe('sent');
  });

  it('sends an ordinary arrival and still stops a claim about the business', async () => {
    for (const text of [
      'Morning, I will bring the worktop at 9.',
      "I'll be there at 9am.",
      'The shelf is up. Just finishing the edges.',
      'Is the side gate unlocked?',
      'All the best.',
    ]) {
      const result = await send({ jobId: business().jobId, text });
      expect(result, text).toMatchObject({ outcome: 'sent', body: text });
    }
    const claim = await send({
      jobId: business().jobId,
      text: 'We are fully insured and I guarantee the work.',
    });
    expect(claim.outcome).toBe('blocked');
  });

  it('does not move the conversation, and the other job does not show the message', async () => {
    const side = business();
    const [before] = await t.admin<{ job_id: string | null }>(
      `select job_id from conversations where id = $1`,
      [side.conversationId],
    );
    const otherJobId = await withBusiness(t.db, side, async (scope) => {
      // The VAT joiner is a second contractor in the seed, with no role until a test gives him one.
      await assignRole(scope, { partyId: side.parties.vatContractor, role: 'contractor', by: TEST });
      const jobId = randomUUID();
      await scope.tx.insert(schema.jobs).values({
        id: jobId,
        businessId: scope.businessId,
        objectiveId: side.objectiveId,
        propertyId: side.propertyId,
        customerPartyId: side.parties.customer,
        stage: 'accepted',
      });
      await appendEvent(scope, {
        type: 'job.created',
        actor: TEST,
        subjectId: jobId,
        payload: { objectiveId: side.objectiveId, stage: 'accepted' },
        idempotencyKey: `test:job.created:${jobId}`,
        jobId,
      });
      const assignmentId = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id: assignmentId,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: side.parties.vatContractor,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: TEST,
        subjectId: assignmentId,
        payload: { jobId, contractorPartyId: side.parties.vatContractor, role: 'lead' },
        idempotencyKey: `test:assignment.made:${assignmentId}`,
        jobId,
      });
      return jobId;
    });
    const result = await send({
      jobId: otherJobId,
      contractorPartyId: side.parties.vatContractor,
      text: 'The worktop is measured.',
      idempotencyKey: 'shared-key',
    });
    expect(result).toMatchObject({ outcome: 'sent', body: 'The worktop is measured.' });
    if (result.outcome !== 'sent') return;
    const [after] = await t.admin<{ job_id: string | null }>(
      `select job_id from conversations where id = $1`,
      [side.conversationId],
    );
    expect(after!.job_id).toBe(before!.job_id);
    const [turn] = await t.admin<{ job_id: string }>(`select job_id from turns where id = $1`, [
      result.turnId,
    ]);
    expect(turn!.job_id).toBe(otherJobId);
    const [recorded] = await t.admin<{ idempotency_key: string }>(
      `select idempotency_key from events where subject_id = $1 and type = 'turn.recorded'`,
      [result.turnId],
    );
    expect(recorded!.idempotency_key).toBe(
      `turn.recorded:send:contractor.message:${otherJobId}:${side.parties.vatContractor}:shared-key`,
    );
    const his = await withBusiness(t.db, side, (scope) =>
      readHandymanThread(scope, {
        jobId: otherJobId,
        partyId: side.parties.vatContractor,
        desk: false,
        now: openedAt,
      }),
    );
    expect(his?.messages.map((message) => message.body)).toContain('The worktop is measured.');
    const seededThread = await withBusiness(t.db, side, (scope) =>
      readHandymanThread(scope, {
        jobId: side.jobId,
        partyId: contractor(),
        desk: false,
        now: openedAt,
      }),
    );
    expect(seededThread?.messages.map((message) => message.body)).not.toContain('The worktop is measured.');
  });

  it('links a reply to the complaint he names, once, and only while that reply stands delivered', async () => {
    const first = business().inboundTurnId;
    const second = randomUUID();
    await withBusiness(t.db, business(), async (scope) => {
      for (const turnId of [first, second])
        await appendEvent(scope, {
          type: 'turn.complaint_passed',
          actor: TEST,
          subjectId: turnId,
          payload: { jobId: business().jobId, contractorPartyId: contractor(), burstFirstTurnId: first },
          idempotencyKey: `test:thread:passed:${turnId}`,
          jobId: business().jobId,
        });
      // One burst, one card: raised for its first turn.
      await raiseComplaintWithHandyman(scope, {
        turnId: first,
        conversationId: business().conversationId,
        jobId: business().jobId,
        by: TEST,
        at: openedAt,
      });
    });
    const open = async () =>
      (
        await withBusiness(t.db, business(), (scope) =>
          readHandymanThread(scope, {
            jobId: business().jobId,
            partyId: contractor(),
            desk: false,
            now: openedAt,
          }),
        )
      )?.openComplaintTurnId;
    const answered = async () =>
      await withBusiness(t.db, business(), (scope) => complaintAnswered(scope, first, contractor()));
    const words = 'Morning, the isolator is under the sink.';
    // The thread offers the burst's card turn, not its last message.
    expect(await open()).toBe(first);
    const offered = await withBusiness(t.db, business(), (scope) =>
      readHandymanThread(scope, {
        jobId: business().jobId,
        partyId: contractor(),
        desk: false,
        now: openedAt,
      }),
    );
    expect(offered?.openComplaintTurnIds?.sort()).toEqual([first, second].sort());
    await send({ jobId: business().jobId, text: words });
    await send({ jobId: business().jobId, text: words, answersComplaint: second });
    expect(await open()).toBe(first);
    expect(await answered()).toBe(false);

    const key = `test:${randomUUID()}`;
    const reply = await send({
      jobId: business().jobId,
      text: words,
      answersComplaint: first,
      idempotencyKey: key,
    });
    expect(reply.outcome).toBe('sent');
    expect(await open()).toBeNull();
    expect(await answered()).toBe(true);
    const sentBefore = providers.messaging.sent.length;
    // The same request again goes nowhere new and breaks nothing.
    const again = await send({
      jobId: business().jobId,
      text: words,
      answersComplaint: first,
      idempotencyKey: key,
    });
    expect(again).toMatchObject({ outcome: 'sent', turnId: reply.outcome === 'sent' ? reply.turnId : '' });
    expect(providers.messaging.sent.length).toBe(sentBefore);
    // Replayed naming another complaint, it is still the one send and still answers only the first.
    await send({ jobId: business().jobId, text: words, answersComplaint: second, idempotencyKey: key });
    expect(providers.messaging.sent.length).toBe(sentBefore);
    expect(await answered()).toBe(true);
    expect(
      await withBusiness(t.db, business(), (scope) => complaintAnswered(scope, second, contractor())),
    ).toBe(false);

    // A reply the gate failed to send is the aftercare clock's case (shared `complaintAnswered`);
    // failing a delivery here would leave a card on the shared file for later tests.
  });

  /** A canonical complaint handoff to this handyman, as the desk raises it for a burst's first message. */
  async function raiseComplaint(): Promise<string> {
    const turnId = randomUUID();
    await withBusiness(t.db, business(), async (scope) => {
      await appendEvent(scope, {
        type: 'turn.complaint_passed',
        actor: TEST,
        subjectId: turnId,
        payload: { jobId: business().jobId, contractorPartyId: contractor() },
        idempotencyKey: `test:thread:passed:${turnId}`,
        jobId: business().jobId,
      });
      await raiseComplaintWithHandyman(scope, {
        turnId,
        conversationId: business().conversationId,
        jobId: business().jobId,
        by: TEST,
        at: openedAt,
      });
    });
    return turnId;
  }
  const keyOf = (key: string) => `contractor.message:${business().jobId}:${contractor()}:${key}`;
  const stands = (complaintTurnId: string) =>
    withBusiness(t.db, business(), (scope) => complaintAnswered(scope, complaintTurnId, contractor()));

  const gateSend = (key: string, body: string, answersComplaint?: string) =>
    sendMessage(
      t.db,
      business(),
      {
        sender: 'contractor.message',
        approver: approver(),
        toPartyId: business().parties.customer,
        jobId: business().jobId,
        channel: 'whatsapp',
        body,
        idempotencyKey: keyOf(key),
        ...(answersComplaint ? { answersComplaint } : {}),
      },
      { providers, now: () => openedAt },
    );

  it('counts a reply that went and never reached the case file, from the send alone', async () => {
    const complaint = await raiseComplaint();
    const key = `test:${randomUUID()}`;
    // The worker stopped right after the gate sent it, so nothing was landed afterwards.
    const gone = await gateSend(key, 'Morning, the stopcock is behind the panel.', complaint);
    expect(gone.outcome).toBe('sent');
    expect(await stands(complaint)).toBe(true);
    // The same request replayed sends nothing more and still answers it.
    const sentBefore = providers.messaging.sent.length;
    await send({
      jobId: business().jobId,
      text: 'Morning, the stopcock is behind the panel.',
      idempotencyKey: key,
      answersComplaint: complaint,
    });
    expect(providers.messaging.sent.length).toBe(sentBefore);
    expect(await stands(complaint)).toBe(true);
  });

  it('keeps the first send for a key, with its link or none, whatever a same-key request carries', async () => {
    const complaint = await raiseComplaint();
    const plainKey = `test:${randomUUID()}`;
    const sentBefore = providers.messaging.sent.length;
    await send({
      jobId: business().jobId,
      text: 'Evening, the meter is in the porch.',
      idempotencyKey: plainKey,
    });
    const changed = await send({
      jobId: business().jobId,
      text: 'Evening, a different message.',
      idempotencyKey: plainKey,
      answersComplaint: complaint,
    });
    expect(changed).toMatchObject({ outcome: 'sent', body: 'Evening, the meter is in the porch.' });
    expect(providers.messaging.sent.length).toBe(sentBefore + 1);
    expect(await stands(complaint)).toBe(false);

    const linkedKey = `test:${randomUUID()}`;
    await send({
      jobId: business().jobId,
      text: 'Night, the key safe code is 1234.',
      idempotencyKey: linkedKey,
      answersComplaint: complaint,
    });
    await send({ jobId: business().jobId, text: 'Night, something else.', idempotencyKey: linkedKey });
    expect(providers.messaging.sent.length).toBe(sentBefore + 2);
    expect(await stands(complaint)).toBe(true);
  });

  it('lets overlapping same-key requests send once, the link being the one of the words that went', async () => {
    const complaint = await raiseComplaint();
    const key = `test:${randomUUID()}`;
    const sentBefore = providers.messaging.sent.length;
    const [plain, linked] = await Promise.all([
      send({ jobId: business().jobId, text: 'Routine: on my way.', idempotencyKey: key }),
      send({
        jobId: business().jobId,
        text: 'Answer: the stopcock is behind the panel.',
        idempotencyKey: key,
        answersComplaint: complaint,
      }),
    ]);
    expect(providers.messaging.sent.length).toBe(sentBefore + 1);
    // Whichever request the gate reserved the key for is the one that went, and the link is its own: the
    // provider's own body says which, whatever each request was handed back.
    const wire = providers.messaging.sent.at(-1)!;
    expect(await stands(complaint)).toBe(JSON.stringify(wire).includes('Answer: the stopcock'));
    expect([plain, linked].map((result) => result.outcome)).toContain('sent');
  });

  it('answers nothing by a message to a complaint that is not his to answer', async () => {
    const key = `test:${randomUUID()}`;
    const stranger = randomUUID();
    const sent = await send({
      jobId: business().jobId,
      text: 'Noon, the gate code is 4321.',
      idempotencyKey: key,
      answersComplaint: stranger,
    });
    expect(sent.outcome).toBe('sent');
    expect(await stands(stranger)).toBe(false);
  });

  it('offers a complaint only to the handyman it was passed to', async () => {
    const complaint = await raiseComplaint();
    const seenBy = async (partyId: string, desk: boolean) =>
      (
        await withBusiness(t.db, business(), (scope) =>
          readHandymanThread(scope, { jobId: business().jobId, partyId, desk, now: openedAt }),
        )
      )?.openComplaintTurnId;
    expect(await seenBy(contractor(), false)).toBe(complaint);
    expect(await seenBy(business().parties.customer, true)).toBeNull();
  });

  it('sends the same message once, and a blocked one never uses the key up', async () => {
    const key = `test:${randomUUID()}`;
    const blocked = await send({
      jobId: business().jobId,
      text: 'I can do it for £60 cash if that suits',
      idempotencyKey: key,
    });
    expect(blocked.outcome).toBe('blocked');
    if (blocked.outcome !== 'blocked') return;
    expect(blocked.explanations[0]).toBe(
      'We can\'t send "£60" because only the price on the quote can be sent.',
    );
    expect(blocked.explanations).toContain(
      'We can\'t send "cash" because the customer pays Handy, not you directly.',
    );
    expect(blocked.explanations.join(' ')).not.toMatch(/ben|held for/i);
    expect(blocked.presets.map((preset) => preset.id)).toEqual(
      HANDYMAN_MESSAGE_TEMPLATES.map((preset) => preset.id),
    );
    const sentBefore = providers.messaging.sent.length;
    const again = await send({
      jobId: business().jobId,
      text: 'Morning, the isolator is under the sink.',
      idempotencyKey: key,
    });
    expect(again).toMatchObject({ outcome: 'sent', body: 'Morning, the isolator is under the sink.' });
    expect(providers.messaging.sent.length).toBe(sentBefore + 1);

    const duplicate = await send({
      jobId: business().jobId,
      text: 'Morning, the isolator is under the sink.',
      idempotencyKey: key,
    });
    expect(duplicate).toMatchObject({
      outcome: 'sent',
      turnId: again.outcome === 'sent' ? again.turnId : '',
      body: 'Morning, the isolator is under the sink.',
    });
    expect(providers.messaging.sent.length).toBe(sentBefore + 1);
  });

  it('stops a contact detail, cash and an empty message in plain words, and sends nothing', async () => {
    const sentBefore = providers.messaging.sent.length;
    const turnsBefore = await turnCount(business().conversationId);
    const refused = await t.admin<{ n: number }>(
      `select count(*)::int as n from events where type = 'send.refused' and business_id = $1`,
      [business().businessId],
    );
    for (const [text, explanation] of [
      [
        'Give me a ring on 07700 900123 when you are in',
        'We can\'t send "07700 900123" because it shares your number, and your personal details are never shown; every message goes through the business number.',
      ],
      [
        'Drop me a line at sam@example.invalid',
        'We can\'t send "sam@example.invalid" because it shares your email address, and your personal details are never shown; every message goes through the business number.',
      ],
      [
        'Chat to me on wa.me/447700900123',
        'We can\'t send "wa.me/447700900123" because it shares your link, and your personal details are never shown; every message goes through the business number.',
      ],
      [
        'Have a look at my instagram for photos',
        'We can\'t send "my instagram" because it shares your social handle, and your personal details are never shown; every message goes through the business number.',
      ],
      [
        'Message me on my Instagram',
        'We can\'t send "Message me on my Instagram" because it shares your social handle, and your personal details are never shown; every message goes through the business number.',
      ],
      [
        'Easier to message me on my whatsapp',
        'We can\'t send "message me on my whatsapp" because it shares your social handle, and your personal details are never shown; every message goes through the business number.',
      ],
      [
        'Just call me directly about it',
        'We can\'t send "call me directly" because it asks them to contact you directly, and every message goes through the business number.',
      ],
      [
        'Text me directly if anything changes',
        'We can\'t send "Text me directly" because it asks them to contact you directly, and every message goes through the business number.',
      ],
      [
        'Please pay cash when you see me',
        'We can\'t send "cash" because the customer pays Handy, not you directly.',
      ],
      [
        'You can do a bank transfer if easier',
        'We can\'t send "bank transfer" because the customer pays Handy, not you directly.',
      ],
      [
        'We always bring our own dust sheets.',
        'We can\'t send "We always bring" because it reads as the business making a promise or a claim.',
      ],
      [
        'I can come round another day instead.',
        'We can\'t send "i can come round" because moving a visit goes through the diary - give a time today, or say you are on your way.',
      ],
      ['', 'Type a message, or pick a quick one.'],
    ] as const) {
      const result = await send({ jobId: business().jobId, text });
      expect(result.outcome, text).toBe('blocked');
      if (result.outcome === 'blocked') expect(result.explanations, text).toContain(explanation);
    }
    expect(providers.messaging.sent.length).toBe(sentBefore);
    expect(await turnCount(business().conversationId)).toBe(turnsBefore);
    const refusedAfter = await t.admin<{ n: number }>(
      `select count(*)::int as n from events where type = 'send.refused' and business_id = $1`,
      [business().businessId],
    );
    expect(refusedAfter[0]!.n).toBe(refused[0]!.n);
  });

  it('sends a quick message as ordinary words while WhatsApp is open, and the quick message wins over typed words', async () => {
    const result = await send({
      jobId: business().jobId,
      preset: 'on_my_way',
      text: 'I can do it for £60',
    });
    expect(result).toMatchObject({
      outcome: 'sent',
      channel: 'whatsapp',
      body: 'On my way.',
      fellBackToSms: false,
    });
    const wire = wiresTo(business().customerPhone).at(-1);
    expect(wire).toMatchObject({ channel: 'whatsapp', body: 'On my way.' });
    expect(wire && 'template' in wire ? wire.template : undefined).toBeUndefined();
  });

  it('refuses typed words and quick replies once WhatsApp is shut', async () => {
    const sentBefore = providers.messaging.sent.length;
    const typed = await send(
      { jobId: business().jobId, text: 'Morning, the isolator is under the sink.' },
      shutAt(),
    );
    expect(typed).toMatchObject({
      outcome: 'blocked',
      explanations: ['WhatsApp is closed until they message. Messages do not go by text instead.'],
    });
    expect(providers.messaging.sent.length).toBe(sentBefore);

    for (const preset of ['on_my_way', 'running_late', 'arrived', 'need_access'] as const) {
      expect(await send({ jobId: business().jobId, preset }, shutAt())).toMatchObject({
        outcome: 'blocked',
        explanations: ['WhatsApp is closed until they message. Messages do not go by text instead.'],
      });
    }
    expect(providers.messaging.sent).toHaveLength(sentBefore);
  });

  it('asks for photos as his fixed words while WhatsApp is open, once however often he taps', async () => {
    expect(HANDYMAN_MESSAGE_TEMPLATES.map((preset) => preset.id)).not.toContain('ask_for_photos');
    const idempotencyKey = `ask_for_photos:${randomUUID()}`;
    const first = await send({ jobId: business().jobId, preset: 'ask_for_photos', idempotencyKey });
    expect(first).toMatchObject({ outcome: 'sent', channel: 'whatsapp', body: HANDYMAN_PHOTO_REQUEST.body });
    const wire = wiresTo(business().customerPhone).at(-1);
    expect(wire).toMatchObject({ channel: 'whatsapp', body: HANDYMAN_PHOTO_REQUEST.body });
    expect(wire && 'template' in wire ? wire.template : undefined).toBeUndefined();
    const sent = providers.messaging.sent.length;
    const again = await send({ jobId: business().jobId, preset: 'ask_for_photos', idempotencyKey });
    expect(again).toMatchObject({ outcome: 'sent', body: HANDYMAN_PHOTO_REQUEST.body });
    expect(providers.messaging.sent).toHaveLength(sent);
  });

  it('holds his ask for photos for Ben once WhatsApp is shut and no approved template carries it', async () => {
    const openCards = () =>
      t.admin<{ reason: string; context: Record<string, unknown> }>(
        `select reason, context from exceptions
          where business_id = $1 and job_id = $2 and kind = 'message_unsent' and resolved_at is null`,
        [business().businessId, business().jobId],
      );
    const sentBefore = providers.messaging.sent.length;
    for (let tap = 0; tap < 2; tap++)
      expect(await send({ jobId: business().jobId, preset: 'ask_for_photos' }, shutAt())).toMatchObject({
        outcome: 'blocked',
        explanations: [
          'WhatsApp is closed until they message, so the ask for photos has gone to Ben to send another way.',
        ],
      });
    expect(providers.messaging.sent).toHaveLength(sentBefore);
    expect(await openCards()).toEqual([
      { reason: 'message_unsent', context: { refusal: 'photo_request_window_shut' } },
    ]);
  });

  it('asks for photos as the approved utility template once WhatsApp is shut and it is configured', async () => {
    const id = `HX${'c'.repeat(32)}`;
    const idempotencyKey = `ask_for_photos:${randomUUID()}`;
    const input = { jobId: business().jobId, preset: 'ask_for_photos' as const, idempotencyKey };
    expect(await send(input, shutAt())).toMatchObject({ outcome: 'blocked' });
    await setTestSetting(t.db, business(), 'comms.approved_templates', {
      quote_photos_request_v1: { approved: true, id },
    });
    try {
      const result = await send(input, shutAt());
      const count = providers.messaging.sent.length;
      expect(await send(input, shutAt())).toMatchObject({ outcome: 'sent' });
      expect(providers.messaging.sent).toHaveLength(count);
      expect(result).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
      if (result.outcome !== 'sent') return;
      expect(result.body).toBe(
        "Hi Test, we're pricing up fix the dripping kitchen tap for you. Could you send us a few photos or a short video of it? Just reply to this message. If you send a video, talk us through what needs doing.",
      );
      const wire = wiresTo(business().customerPhone).at(-1);
      expect(wire && 'template' in wire ? wire.template : undefined).toEqual({
        id,
        variables: { '1': 'Test', '2': 'fix the dripping kitchen tap' },
      });
      // His other words still do not go with the window shut.
      expect(await send({ jobId: business().jobId, preset: 'on_my_way' }, shutAt())).toMatchObject({
        outcome: 'blocked',
      });
    } finally {
      await setTestSetting(t.db, business(), 'comms.approved_templates', {});
    }
  });

  it('is absent when the job is not his', async () => {
    const { jobId } = await assignedCustomer([]);
    await withBusiness(t.db, business(), async (scope) => {
      await scope.tx
        .update(schema.assignments)
        .set({ releasedAt: openedAt, releasedReason: 'test' })
        .where(and(eq(schema.assignments.businessId, scope.businessId), eq(schema.assignments.jobId, jobId)));
      const [row] = await scope.tx
        .select({ id: schema.assignments.id })
        .from(schema.assignments)
        .where(and(eq(schema.assignments.businessId, scope.businessId), eq(schema.assignments.jobId, jobId)));
      await appendEvent(scope, {
        type: 'assignment.released',
        actor: TEST,
        subjectId: row!.id,
        payload: {},
        idempotencyKey: `test:released:${row!.id}`,
        jobId,
      });
    });
    expect(await send({ jobId, text: 'Morning' })).toEqual({ outcome: 'absent' });
    expect(
      await send({
        jobId: business().jobId,
        text: 'Morning',
        contractorPartyId: business().parties.vatContractor,
      }),
    ).toEqual({ outcome: 'absent' });
    expect(await send({ jobId: business().jobId, text: 'Morning' }, openedAt, seeded.second)).toEqual({
      outcome: 'absent',
    });
  });

  it('uses SMS when she has never been on WhatsApp: his own words and quick replies only from the masked pool number, never to a landline', async () => {
    const phone = mobile();
    const sms = await assignedCustomer([{ kind: 'phone_e164', value: phone }]);
    // No pool number yet: his own words do not go by SMS from the business number (PRD 18).
    const unmasked = await send({ jobId: sms.jobId, text: 'Morning, the isolator is under the sink.' });
    expect(unmasked).toMatchObject({ outcome: 'blocked' });
    expect(wiresTo(phone)).toEqual([]);
    for (const preset of ['on_my_way', 'running_late', 'arrived', 'need_access'] as const) {
      expect(await send({ jobId: sms.jobId, preset })).toMatchObject({ outcome: 'blocked' });
    }
    expect(wiresTo(phone)).toEqual([]);

    await setTestSetting(t.db, business(), 'call.pool_numbers', [POOL]);
    await withBusiness(t.db, business(), (scope) =>
      setMaskedNumber(scope, { partyId: contractor(), maskedNumber: POOL, by: TEST }, openedAt),
    );
    await withBusiness(t.db, business(), (scope) =>
      openJobMaskedSession(
        scope,
        {
          jobId: sms.jobId,
          contractorPartyId: contractor(),
          by: TEST,
        },
        openedAt,
      ),
    );
    try {
      for (const preset of ['on_my_way', 'running_late', 'arrived', 'need_access'] as const) {
        expect(await send({ jobId: sms.jobId, preset })).toMatchObject({ outcome: 'sent', channel: 'sms' });
        expect(wiresTo(phone).at(-1)?.from).toBe(POOL);
      }
      const text = await send({ jobId: sms.jobId, text: 'Morning, the isolator is under the sink.' });
      expect(text).toMatchObject({ outcome: 'sent', channel: 'sms', fellBackToSms: false });
      expect(wiresTo(phone).at(-1)).toEqual(
        expect.objectContaining({
          channel: 'sms',
          from: POOL,
          to: phone,
          body: 'Morning, the isolator is under the sink.',
        }),
      );
    } finally {
      await withBusiness(t.db, business(), (scope) =>
        closeMaskedSession(scope, { jobId: sms.jobId, reason: 'released', by: TEST }, openedAt),
      );
      await setTestSetting(t.db, business(), 'call.pool_numbers', []);
    }

    // A landline takes no SMS: the line type is read first (PRD 4), and nothing goes.
    const line = landline();
    const fixed = await assignedCustomer([{ kind: 'phone_e164', value: line }]);
    providers.messaging.lineTypes.set(line, 'landline');
    await setTestSetting(t.db, business(), 'call.pool_numbers', [POOL]);
    await withBusiness(t.db, business(), (scope) =>
      setMaskedNumber(scope, { partyId: contractor(), maskedNumber: POOL, by: TEST }, openedAt),
    );
    await withBusiness(t.db, business(), (scope) =>
      openJobMaskedSession(
        scope,
        {
          jobId: fixed.jobId,
          contractorPartyId: contractor(),
          by: TEST,
        },
        openedAt,
      ),
    );
    const bySms = await send({ jobId: fixed.jobId, preset: 'running_late' });
    expect(bySms).toEqual({
      outcome: 'failed',
      explanation: 'Their number cannot take a text, so it was not sent.',
    });
    expect(providers.messaging.lookedUp).toContain(line);
    expect(wiresTo(line)).toEqual([]);
    await withBusiness(t.db, business(), (scope) =>
      closeMaskedSession(scope, { jobId: fixed.jobId, reason: 'released', by: TEST }, openedAt),
    );
    await setTestSetting(t.db, business(), 'call.pool_numbers', []);
  });

  it('uses email when that is the only address, and says so when there is no address at all', async () => {
    const address = `sandbox-${serial++}@example.invalid`;
    const mail = await assignedCustomer([{ kind: 'email', value: address }]);
    const sent = await send({ jobId: mail.jobId, text: 'Morning, the isolator is under the sink.' });
    expect(sent).toMatchObject({ outcome: 'sent', channel: 'email', fellBackToSms: false });
    expect(emailTo(address)).toEqual([
      expect.objectContaining({ to: address, text: 'Morning, the isolator is under the sink.' }),
    ]);

    const none = await assignedCustomer([]);
    const blocked = await send({ jobId: none.jobId, text: 'Morning' });
    expect(blocked).toMatchObject({
      outcome: 'blocked',
      explanations: ['There is no number for them, so nothing can be sent.'],
    });
    expect(providers.email.sent.filter((message) => message.to === address)).toHaveLength(1);
  });

  it('reads the thread on the job, with no number on it, and only for the handyman who holds it', async () => {
    const view = await withBusiness(t.db, business(), (scope) =>
      readHandymanThread(scope, {
        jobId: business().jobId,
        partyId: contractor(),
        desk: false,
        now: openedAt,
      }),
    );
    expect(view).toMatchObject({
      jobId: business().jobId,
      customerName: 'Test Customer',
      banner: HANDYMAN_THREAD_BANNER,
      window: { state: 'open', channel: 'whatsapp', notice: null },
      presets: [...HANDYMAN_MESSAGE_TEMPLATES],
    });
    const messages = view?.messages ?? [];
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          body: 'Hi, my kitchen tap is dripping. Can you take a look?',
          from: 'customer',
          direction: 'in',
          status: 'received',
        }),
        expect.objectContaining({
          body: 'Thanks for getting in touch. Is it dripping from the spout or the base?',
          from: 'desk',
          direction: 'out',
        }),
        expect.objectContaining({
          body: 'Morning, the isolator is under the sink.',
          from: 'handyman',
          direction: 'out',
          status: 'sent',
        }),
      ]),
    );
    const json = JSON.stringify(view);
    for (const hidden of [
      business().customerPhone,
      business().contractorPhone,
      business().businessPhone,
      business().customerEmail,
    ])
      expect(json).not.toContain(hidden);
    expect(json).not.toContain('jobTitle');

    expect(
      await withBusiness(t.db, business(), (scope) =>
        readHandymanThread(scope, {
          jobId: business().jobId,
          partyId: business().parties.vatContractor,
          desk: false,
          now: openedAt,
        }),
      ),
    ).toBeNull();
    expect(
      await withBusiness(t.db, business(), (scope) =>
        readHandymanThread(scope, {
          jobId: business().jobId,
          partyId: business().parties.operator,
          desk: true,
          now: openedAt,
        }),
      ),
    ).toMatchObject({ jobId: business().jobId });
    expect(
      await withBusiness(t.db, seeded.second, (scope) =>
        readHandymanThread(scope, {
          jobId: business().jobId,
          partyId: contractor(),
          desk: true,
          now: openedAt,
        }),
      ),
    ).toBeNull();
  });

  it('retries a definitively failed photo ask and then deduplicates its success', async () => {
    const input = {
      jobId: business().jobId,
      preset: 'ask_for_photos' as const,
      idempotencyKey: `ask_for_photos:${randomUUID()}`,
    };
    const original = providers;
    providers = createFakeProviders();
    try {
      providers.messaging.failNext('whatsapp', business().customerPhone, 11200);
      expect(await send(input)).toMatchObject({ outcome: 'failed' });
      providers = original;
      expect(await send(input)).toMatchObject({ outcome: 'sent' });
      const count = providers.messaging.sent.length;
      expect(await send(input)).toMatchObject({ outcome: 'sent' });
      expect(providers.messaging.sent).toHaveLength(count);
    } finally {
      providers = original;
    }
  });

  it('does not ask for photo replies by SMS even with a masked number, and uses email when available', async () => {
    const phone = mobile();
    const customer = await assignedCustomer([{ kind: 'phone_e164', value: phone }]);
    await withBusiness(t.db, business(), (scope) =>
      openMaskedSession(
        scope,
        {
          jobId: customer.jobId,
          customerPartyId: customer.partyId,
          contractorPartyId: contractor(),
          number: POOL,
          by: TEST,
        },
        openedAt,
      ),
    );
    try {
      expect(await send({ jobId: customer.jobId, preset: 'ask_for_photos' })).toMatchObject({
        outcome: 'blocked',
        explanations: ["The customer can't send photos by text. Quote from the description or call them."],
      });
      expect(
        await sendMessage(
          t.db,
          business(),
          {
            sender: 'contractor.message',
            approver: approver(),
            toPartyId: customer.partyId,
            jobId: customer.jobId,
            channel: 'sms',
            body: HANDYMAN_PHOTO_REQUEST.body,
            mediaReplyRequired: true,
            idempotencyKey: randomUUID(),
          },
          { providers, now: () => openedAt },
        ),
      ).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
      expect(wiresTo(phone)).toEqual([]);
      const email = 'photo-reply@example.invalid';
      await withBusiness(t.db, business(), (scope) =>
        addIdentifier(scope, {
          partyId: customer.partyId,
          address: { kind: 'email', value: email },
          source: 'staff',
          by: TEST,
        }),
      );
      expect(await send({ jobId: customer.jobId, preset: 'ask_for_photos' })).toMatchObject({
        outcome: 'sent',
        channel: 'email',
      });
      expect(emailTo(email)).toHaveLength(1);
      expect(wiresTo(phone)).toEqual([]);
    } finally {
      await withBusiness(t.db, business(), (scope) =>
        closeMaskedSession(scope, { jobId: customer.jobId, by: TEST, reason: 'released' }, openedAt),
      );
    }
  });

  it('reports an email photo-request provider failure without claiming SMS is the cause', async () => {
    const email = 'photo-failure@example.invalid';
    const customer = await assignedCustomer([{ kind: 'email', value: email }]);
    providers.email.failNext(email);
    expect(await send({ jobId: customer.jobId, preset: 'ask_for_photos' })).toEqual({
      outcome: 'failed',
      explanation: 'That did not go through. It was not sent. Try again.',
    });
    expect(emailTo(email)).toEqual([]);
  });

  it.each(['immediate', 'temporary', 'receipt'] as const)(
    'does not fall back to SMS for a photo ask after %s rejection',
    async (mode) => {
      const customer = await wroteOnWhatsApp();
      await withBusiness(t.db, business(), (scope) =>
        openMaskedSession(
          scope,
          {
            jobId: customer.jobId,
            customerPartyId: customer.partyId,
            contractorPartyId: contractor(),
            number: POOL,
            by: TEST,
          },
          openedAt,
        ),
      );
      try {
        if (mode !== 'receipt')
          providers.messaging.failNext('whatsapp', customer.phone, mode === 'temporary' ? 11200 : 63003);
        const result = await send({ jobId: customer.jobId, preset: 'ask_for_photos' });
        if (mode !== 'receipt') {
          expect(result).toMatchObject({
            outcome: 'failed',
            explanation: 'That did not go through. It was not sent. Try again.',
          });
        } else {
          expect(result).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
          const outgoing = wiresTo(customer.phone).at(-1)!;
          expect(
            await deliveryReported(
              t.db,
              business(),
              { deliveryId: outgoing.id, status: 'failed', code: 63024 },
              { providers, now: () => openedAt },
            ),
          ).toMatchObject({ outcome: 'failed' });
        }
        expect(wiresTo(customer.phone).some((message) => message.channel === 'sms')).toBe(false);
      } finally {
        await withBusiness(t.db, business(), (scope) =>
          closeMaskedSession(scope, { jobId: customer.jobId, by: TEST, reason: 'released' }, openedAt),
        );
      }
    },
  );

  it('falls back to SMS only when she is not on WhatsApp, and a failed send stays off the thread', async () => {
    const unreachable = await wroteOnWhatsApp();
    providers.messaging.failNext('whatsapp', unreachable.phone, 63003);
    const unmasked = await send({
      jobId: unreachable.jobId,
      text: 'Morning, the isolator is under the sink.',
    });
    // No pool number: his own words do not fall back to SMS from the business number.
    expect(unmasked).toMatchObject({ outcome: 'failed' });
    expect(wiresTo(unreachable.phone)).toEqual([]);

    await setTestSetting(t.db, business(), 'call.pool_numbers', [POOL]);
    await withBusiness(t.db, business(), (scope) =>
      setMaskedNumber(scope, { partyId: contractor(), maskedNumber: POOL, by: TEST }, openedAt),
    );
    await withBusiness(t.db, business(), (scope) =>
      openJobMaskedSession(
        scope,
        {
          jobId: unreachable.jobId,
          contractorPartyId: contractor(),
          by: TEST,
        },
        openedAt,
      ),
    );
    try {
      // Intent: once WhatsApp refuses her number it is not asked again; the masked number texts her.
      const straight = await send({
        jobId: unreachable.jobId,
        text: 'Morning, the isolator is under the sink, again.',
      });
      expect(straight).toMatchObject({ outcome: 'sent', channel: 'sms', fellBackToSms: false });
      expect(wiresTo(unreachable.phone)).toEqual([
        expect.objectContaining({
          channel: 'sms',
          from: POOL,
          to: unreachable.phone,
          body: 'Morning, the isolator is under the sink, again.',
        }),
      ]);

      const refusedNow = await wroteOnWhatsApp();
      await withBusiness(t.db, business(), (scope) =>
        openJobMaskedSession(
          scope,
          { jobId: refusedNow.jobId, contractorPartyId: contractor(), by: TEST },
          openedAt,
        ),
      );
      providers.messaging.failNext('whatsapp', refusedNow.phone, 63003);
      const fell = await send({ jobId: refusedNow.jobId, text: 'Morning, I am outside.' });
      expect(fell).toMatchObject({ outcome: 'sent', channel: 'sms', fellBackToSms: true });
      expect(wiresTo(refusedNow.phone)).toEqual([
        expect.objectContaining({ channel: 'sms', from: POOL, body: 'Morning, I am outside.' }),
      ]);
    } finally {
      await setTestSetting(t.db, business(), 'call.pool_numbers', []);
    }

    const dropped = await wroteOnWhatsApp();
    const went = await send({ jobId: dropped.jobId, text: 'Morning, the isolator is under the sink.' });
    expect(went.outcome).toBe('sent');
    providers.messaging.failNext('whatsapp', dropped.phone, 11200);
    const failed = await send({ jobId: dropped.jobId, text: 'This one did not go.' });
    expect(failed).toEqual({
      outcome: 'failed',
      explanation: 'That did not go through. It was not sent. Try again.',
    });
    const view = await withBusiness(t.db, business(), (scope) =>
      readHandymanThread(scope, {
        jobId: dropped.jobId,
        partyId: contractor(),
        desk: false,
        now: openedAt,
      }),
    );
    expect(view?.messages.map((message) => message.body)).toContain(
      'Morning, the isolator is under the sink.',
    );
    expect(view?.messages.map((message) => message.body)).not.toContain('This one did not go.');
    const [row] = await t.admin<{ status: string }>(`select status from turns where body = $1`, [
      'This one did not go.',
    ]);
    expect(row?.status).toBe('failed');
  });

  // Last: the failure leaves its card on the shared file, which the tests above would count.
  it('reopens the complaint when the provider reports the linked reply failed, and a replacement answers it', async () => {
    const complaint = await raiseComplaint();
    const failedKey = `test:${randomUUID()}`;
    const first = await send({
      jobId: business().jobId,
      text: 'Dusk, the isolator is under the sink.',
      idempotencyKey: failedKey,
      answersComplaint: complaint,
    });
    expect(first.outcome).toBe('sent');
    expect(await stands(complaint)).toBe(true);
    // The provider reports the reply failed after the gate called it sent.
    await deliveryReported(
      t.db,
      business(),
      { deliveryId: providers.messaging.sent.at(-1)!.id, status: 'failed', code: 131049 },
      { providers, now: () => openedAt },
    );
    expect(await stands(complaint)).toBe(false);
    const replacement = await send({
      jobId: business().jobId,
      text: 'Dusk, trying again: the isolator is under the sink.',
      idempotencyKey: `test:${randomUUID()}`,
      answersComplaint: complaint,
    });
    expect(replacement.outcome).toBe('sent');
    expect(await stands(complaint)).toBe(true);
  });
});

/** She has just written on WhatsApp, and this handyman holds the new job. */
async function wroteOnWhatsApp(at: Date = openedAt) {
  const phone = mobile();
  const arrived = await receiveMessage(
    t.db,
    business(),
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business().businessPhone}`,
      body: 'Hi, can you fix my tap?',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => at },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  const jobId = await withBusiness(t.db, business(), async (scope) => {
    const { jobId: opened } = await openEnquiryJob(scope, { customerPartyId: arrived.partyId, by: TEST });
    const assignmentId = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id: assignmentId,
      businessId: scope.businessId,
      jobId: opened,
      contractorPartyId: contractor(),
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: TEST,
      subjectId: assignmentId,
      payload: { jobId: opened, contractorPartyId: contractor(), role: 'lead' },
      idempotencyKey: `test:assignment:${assignmentId}`,
      jobId: opened,
    });
    return opened;
  });
  return { phone, partyId: arrived.partyId, jobId };
}

it.each(['person', 'automated'] as const)(
  'delayed SMS fallback after unrelated customer input respects the %s sender',
  async (kind) => {
    const customer = await wroteOnWhatsApp();
    const fallbackPool = '+447700900998';
    await setTestSetting(t.db, business(), 'call.pool_numbers', [fallbackPool]);
    if (kind === 'person')
      await withBusiness(t.db, business(), (scope) =>
        openMaskedSession(
          scope,
          {
            jobId: customer.jobId,
            customerPartyId: customer.partyId,
            contractorPartyId: contractor(),
            number: fallbackPool,
            by: TEST,
          },
          openedAt,
        ),
      );
    const body =
      kind === 'person'
        ? 'Morning, the isolator is under the sink.'
        : inboundHoldingBody(business().businessPhone);
    const result =
      kind === 'person'
        ? await send({ jobId: customer.jobId, text: body })
        : await sendMessage(
            t.db,
            business(),
            {
              sender: 'system.notification',
              approver: systemActor('notification'),
              toPartyId: customer.partyId,
              jobId: customer.jobId,
              body,
              channel: 'whatsapp',
              preparedThrough: await withBusiness(t.db, business(), (scope) =>
                customerInputSequence(scope, customer.partyId),
              ),
              idempotencyKey: randomUUID(),
            },
            { providers, now: () => openedAt },
          );
    expect(result).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
    const outgoing = wiresTo(customer.phone).at(-1)!;
    await receiveMessage(
      t.db,
      business(),
      {
        channel: 'sms',
        from: customer.phone,
        to: business().businessPhone,
        body: 'Thanks, I have found the parking space.',
        providerMessageId: randomUUID(),
      },
      { now: () => openedAt },
    );
    const report = () =>
      deliveryReported(
        t.db,
        business(),
        { deliveryId: outgoing.id, status: 'failed', code: 63024 },
        { providers, now: () => openedAt },
      );
    expect(await report()).toMatchObject({ outcome: kind === 'person' ? 'fell_back' : 'failed' });
    expect(wiresTo(customer.phone).map((message) => message.channel)).toEqual(
      kind === 'person' ? ['whatsapp', 'sms'] : ['whatsapp'],
    );
    if (kind === 'person') expect(wiresTo(customer.phone).at(-1)).toMatchObject({ from: fallbackPool, body });
    expect(await report()).toMatchObject({ outcome: 'unchanged' });
    expect(wiresTo(customer.phone)).toHaveLength(kind === 'person' ? 2 : 1);
  },
);
