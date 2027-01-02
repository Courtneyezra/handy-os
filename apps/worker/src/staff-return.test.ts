/**
 * A staff message takes the desk chat and the customer's wait hands it back (HAO-952 part 4; the
 * captain's rule "Staff keep the chat; the AI returns if a customer waits 10 minutes"), end to end on
 * the production path: a staff message sent through `sendDeskMessage`, the customer's reply read by the
 * desk worked with `PRODUCTION_DESK_FLAGS`, and the queue run by `createWorker` over the real
 * `queueHandlers`, with `scopedCase` wired as `startWorker` wires it.
 *
 * Scenario "Ben answers, the customer replies" has two branches, one test each: the customer waits
 * ten working minutes, or Ben presses Release. A third test keeps a chat someone took with Take over.
 * The models are scripted and the providers are fakes; the customers are invented, on Ofcom drama
 * numbers. What the scripted lead does with the staff words proves the host's behaviour, not a real
 * model's instruction-following.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM, COMMUNICATION_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import {
  dropJoblessStaffCopies,
  landStaffHistoryOnReturn,
  latestTake,
  replyAfter,
  returnedBefore,
  threadHoldOfParty,
} from '@handy-os/desk';
import { newJob } from '@handy-os/money/testing';
import { deliveryReported, receiveMessage, sendDeskMessage, sendProposedReply } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { autonomySettingKey, partyActor, REMINDER_OPT_OUT_LINE, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import { and, eq, sql } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  listOpenExceptions,
  loadCaseFile,
  queueStaffReturnNow,
  releaseThread,
  saveCaseFile,
  setStaffHandbackMinutes,
  takeThread,
  threadHold,
} from '@handy-os/desk';
import { createFakePaymentProvider } from '@handy-os/money';
import { deskFor, PRODUCTION_DESK_FLAGS, workDeskQueue, type DeskWorkerDeps } from './desk-worker';
import { queueHandlers } from './handlers';
import { leadScopedTurn } from './lead-agent';
import { createWorker } from './queue';

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

// A Tuesday in winter, so UK time is UTC: the desk's sociable hours are 08:00 to 20:00.
let clock = new Date('2026-11-17T10:00:00Z').getTime();
const now = () => new Date(clock);
const later = (ms: number) => void (clock += ms);
const MINUTE = 60_000;

const FIRST = 'Thanks. Is the drip from the spout or from the base of the tap?';
const SECOND = 'Thanks. Is the tap a mixer tap or two separate taps?';
const BEN = 'Ben here: the washers are included in the price, so there is nothing more to pay on the day.';

const models = () =>
  new FakeModelClient({
    router: (call) =>
      call.system === COMMUNICATION_SYSTEM
        ? { communication: { kind: 'none', confidence: 1 } }
        : call.system === CASE_ROUTER_SYSTEM
          ? {
              intent: 'new_enquiry',
              case_id: null,
              urgency: 'none',
              confidence: 0.9,
              entities: { job: null, location: null, when: null },
            }
          : routerReading(),
    specialist: () => ({}),
    lead: ({ messages }) =>
      messages?.at(-1)?.role === 'tool_results'
        ? { final: { rationale: 'Answered the customer.', outcome: 'replied', declined: false } }
        : {
            tools: [
              // Staff promised the washers; the AI keeps that as a note when it answers.
              {
                name: 'update_brief',
                input: {
                  category: 'tap_replacement',
                  fields: [
                    { key: 'job_type', value: 'repair kitchen tap', confidence: 0.9, evidence_message: 1 },
                  ],
                  typed_notes: [
                    {
                      fact: 'staff_promise',
                      value: 'washers included',
                      confidence: 0.95,
                      evidence_message: 3,
                    },
                  ],
                },
              },
              {
                name: 'send_message',
                input: {
                  text: JSON.stringify(messages).includes('when can you come') ? SECOND : FIRST,
                  template: null,
                },
              },
            ],
          },
  });

/** One customer on the production path, and Ben at the desk. */
async function chat(phone: string) {
  const client = models();
  const providers = createFakeProviders(`staff-return-${phone}-`);
  const deskDeps: DeskWorkerDeps = { providers, now, desk: { client }, ...PRODUCTION_DESK_FLAGS };
  const worker = createWorker({
    db: t.db,
    clock: now,
    handlers: queueHandlers({
      db: t.db,
      payments: createFakePaymentProvider(),
      providers,
      scopedCase: () => async (context, caseFileId, releasedItemId) =>
        leadScopedTurn(
          t.db,
          context,
          (assertCurrent) => deskFor(t.db, context, { ...deskDeps, assertCurrent }),
          now,
        )(caseFileId, releasedItemId),
    }),
  });
  let conversationId = '';
  const writes = async (body: string) => {
    const message = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${phone}`,
        to: `whatsapp:${business.businessPhone}`,
        body,
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now },
    );
    if (message.outcome !== 'recorded') throw new Error(`the message was ${message.outcome}`);
    conversationId = message.conversationId;
    later(8_000);
    await workDeskQueue(t.db, business, deskDeps);
  };
  // The offer to refuse quote reminders under the first reply to each number (rulebook A14) is
  // reminder-offer.test.ts's to prove; what the customer heard here leaves it out.
  const toCustomer = () =>
    providers.messaging.sent
      .filter((m) => (m.to === `whatsapp:${phone}` || m.to === phone) && m.body !== REMINDER_OPT_OUT_LINE)
      .map((m) => m.body);
  /** The message arrives and the desk has not read it yet. */
  const arrives = async (body: string) => {
    const message = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${phone}`,
        to: `whatsapp:${business.businessPhone}`,
        body,
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now },
    );
    if (message.outcome !== 'recorded') throw new Error(`the message was ${message.outcome}`);
    conversationId = message.conversationId;
  };
  const staffSends = (words: string, from: string = business.parties.operator) =>
    sendDeskMessage(
      t.db,
      business,
      { conversationId, operatorPartyId: from, words, requestId: randomUUID() },
      { providers, now },
    );
  const benWrites = async (words: string) => {
    const sent = await staffSends(words);
    if (sent.outcome !== 'sent') throw new Error(`Ben's message was ${sent.outcome}`);
  };
  /** The provider's last word on the last message sent to her: it failed, and so does the text that replaces it. */
  const failedForGood = async () => {
    const wire = providers.messaging.sent
      .filter((m) => m.to === `whatsapp:${phone}` || m.to === phone)
      .at(-1)!;
    providers.messaging.failNext('sms', phone, 30008);
    const reported = await deliveryReported(
      t.db,
      business,
      { deliveryId: wire.id, status: 'failed', code: 63016 },
      { providers, now },
    );
    providers.messaging.clearFailures();
    return reported;
  };
  const held = () => withBusiness(t.db, business, (scope) => threadHold(scope, conversationId));
  const returnJobs = () =>
    t.admin<{ run_at: Date; status: string }>(
      `select j.run_at, j.status from queue.jobs j
        where j.business_id = $1 and j.type = 'case.staff_return' and j.payload->>'conversationId' = $2
        order by j.run_at`,
      [business.businessId, conversationId],
    );
  const work = async () => {
    later(8_000);
    await workDeskQueue(t.db, business, deskDeps);
  };
  const caseFile = async () => {
    const [row] = await t.admin<{ id: string }>(
      'select id from case_files where business_id = $1 and conversation_id = $2',
      [business.businessId, conversationId],
    );
    return (await withBusiness(t.db, business, (scope) => loadCaseFile(scope, row!.id)))!.file;
  };
  const leadSaw = (words: string) =>
    client.calls.some((call) => call.role === 'lead' && call.user.includes(words));
  return {
    writes,
    arrives,
    staffSends,
    failedForGood,
    providers,
    phone,
    toCustomer,
    benWrites,
    held,
    returnJobs,
    worker,
    leadSaw,
    leadCalls: () => client.calls.length,
    work,
    caseFile,
    conversation: () => conversationId,
  };
}

const promise = (file: { facts: Array<{ key: string; value: unknown }> }) =>
  file.facts.some((fact) => fact.key === 'brief_note:staff_promise');
const drafts = (file: { held: Array<{ staffSuggestion?: unknown }> }) =>
  file.held.filter((item) => item.staffSuggestion);

it('keeps the chat with Ben, drafts for him only, then answers the customer who waited ten working minutes', async () => {
  const c = await chat('+447700900401');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  expect(c.toCustomer()).toEqual([FIRST]);

  later(2 * MINUTE);
  await c.benWrites(BEN);
  const hold = await c.held();
  expect(hold).toMatchObject({ held: true, by: partyActor(business.parties.operator) });
  expect(hold.suggest).toEqual(expect.any(String));

  // She writes at 10:03: nothing goes to her, the AI's reply waits for Ben as one open draft tied to
  // the hold, nothing the draft asked for is applied to the case, and the wait is on the clock.
  later(MINUTE);
  const wroteAt = now().getTime();
  await c.writes('Great, when can you come?');
  expect(c.toCustomer()).toEqual([FIRST, BEN]);
  const waiting = await c.caseFile();
  const waitingTurn = waiting.turns.find((turn) => turn.body === 'Great, when can you come?')!;
  const settlements = () =>
    withBusiness(
      t.db,
      business,
      async (scope) =>
        (
          await scope.tx
            .select({ id: schema.events.id })
            .from(schema.events)
            .where(
              and(
                eq(schema.events.businessId, scope.businessId),
                eq(schema.events.type, 'turn.intake_settled'),
                eq(schema.events.subjectId, waitingTurn.id),
              ),
            )
        ).length,
    );
  // Read once while staff hold the chat: one settlement for this message before the deadline.
  expect(await settlements()).toBe(1);
  expect(drafts(waiting)).toHaveLength(1);
  expect(drafts(waiting)[0]).toMatchObject({ staffSuggestion: { holdId: hold.suggest } });
  expect(promise(waiting)).toBe(false);
  const [job, ...others] = await c.returnJobs();
  expect(others).toEqual([]);
  expect(new Date(job!.run_at).getTime() - wroteAt).toBe(10 * MINUTE);

  // Not yet due: the chat stays Ben's.
  later(9 * MINUTE);
  await c.worker.runDue();
  await c.work();
  expect(c.toCustomer()).toEqual([FIRST, BEN]);
  expect((await c.held()).held).toBe(true);

  // Due: the chat goes back and the customer's message is read again by the normal intake, which
  // answers, keeps Ben's promise as a note and leaves no draft behind.
  later(2 * MINUTE);
  await c.worker.runDue();
  await c.work();
  expect((await c.returnJobs()).map((j) => j.status)).toEqual(['done']);
  expect(await c.held()).toEqual({ held: false, by: null });
  expect(c.toCustomer()).toEqual([FIRST, BEN, SECOND]);
  const answered = await c.caseFile();
  expect(drafts(answered)).toEqual([]);
  expect(promise(answered)).toBe(true);
  expect(c.leadSaw('what they said is settled')).toBe(true);
  // Read again on return: a second pickup of the same receipt settles under its own key. Reusing the
  // first pickup's key makes the second settlement fail on the duplicate; the turn is handled before
  // settlement is recorded in its own transaction, so an answer may already have gone by then.
  expect(await settlements()).toBe(2);
});

it('does nothing when the clock fires after a person released the chat and the AI left the message', async () => {
  const c = await chat('+447700900407');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  later(2 * MINUTE);
  await c.benWrites(BEN);
  later(MINUTE);
  await c.writes('Great, when can you come?');
  await withBusiness(t.db, business, (scope) =>
    releaseThread(scope, {
      conversationId: c.conversation(),
      by: partyActor(business.parties.operator),
      at: now(),
      idempotencyKey: randomUUID(),
    }),
  );
  later(15 * MINUTE);
  await c.worker.runDue();
  await c.work();
  expect(c.toCustomer()).toEqual([FIRST, BEN]);
  expect((await c.returnJobs()).map((j) => j.status)).toEqual(['done']);
});

it('answers the waiting customer at once when Ben presses Release', async () => {
  const c = await chat('+447700900402');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  later(2 * MINUTE);
  await c.benWrites(BEN);
  later(MINUTE);
  await c.writes('Great, when can you come?');
  expect(c.toCustomer()).toEqual([FIRST, BEN]);

  later(MINUTE);
  const back = await withBusiness(t.db, business, async (scope) => {
    await releaseThread(scope, {
      conversationId: c.conversation(),
      by: partyActor(business.parties.operator),
      at: now(),
      idempotencyKey: randomUUID(),
    });
    return queueStaffReturnNow(scope, { conversationId: c.conversation(), at: now() });
  });
  expect(back.queued).toBe(1);
  await c.worker.runDue();
  await c.work();
  expect(c.toCustomer()).toEqual([FIRST, BEN, SECOND]);
  expect(drafts(await c.caseFile())).toEqual([]);
});

it('counts the customer’s wait in working hours: a message at 9pm is answered at 8:10am', async () => {
  const c = await chat('+447700900403');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  later(2 * MINUTE);
  await c.benWrites(BEN);
  clock = new Date('2026-11-17T21:00:00Z').getTime();
  await c.writes('Great, when can you come?');
  const [job] = await c.returnJobs();
  expect(new Date(job!.run_at).toISOString()).toBe('2026-11-18T08:10:00.000Z');
});

it('never hands back by the clock a chat Ben took with Take over, and never drafts for it', async () => {
  const c = await chat('+447700900404');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  await withBusiness(t.db, business, (scope) =>
    takeThread(scope, {
      conversationId: c.conversation(),
      by: partyActor(business.parties.operator),
      at: now(),
      idempotencyKey: randomUUID(),
    }),
  );
  later(MINUTE);
  await c.writes('Great, when can you come?');
  expect(await c.returnJobs()).toEqual([]);
  expect(drafts(await c.caseFile())).toEqual([]);
  later(120 * MINUTE);
  await c.worker.runDue();
  await c.work();
  expect(c.toCustomer()).toEqual([FIRST]);
  expect((await c.held()).held).toBe(true);
});

it('ignores a return queued for a hold that was released and taken again', async () => {
  const c = await chat('+447700900405');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  later(2 * MINUTE);
  await c.benWrites(BEN);
  later(MINUTE);
  await c.writes('Great, when can you come?');
  // Ben hands the chat back, then writes again: a new hold, and his words answer her.
  await withBusiness(t.db, business, (scope) =>
    releaseThread(scope, {
      conversationId: c.conversation(),
      by: partyActor(business.parties.operator),
      at: now(),
      idempotencyKey: randomUUID(),
    }),
  );
  later(MINUTE);
  await c.benWrites('Ben again: I will ring you this afternoon about the day.');
  later(15 * MINUTE);
  await c.worker.runDue();
  await c.work();
  expect(c.toCustomer()).toEqual([FIRST, BEN, 'Ben again: I will ring you this afternoon about the day.']);
  expect((await c.held()).held).toBe(true);
  expect(drafts(await c.caseFile())).toEqual([]);
});

it('keeps the chat with staff until they release it when the wait is set to 0', async () => {
  const c = await chat('+447700900406');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  await withBusiness(t.db, business, (scope) =>
    setStaffHandbackMinutes(scope, { minutes: 0, by: systemActor('staff-return-test') }),
  );
  later(2 * MINUTE);
  await c.benWrites(BEN);
  later(MINUTE);
  await c.writes('Great, when can you come?');
  expect(await c.returnJobs()).toEqual([]);
  later(240 * MINUTE);
  await c.worker.runDue();
  expect(c.toCustomer()).toEqual([FIRST, BEN]);
  // The setting is the business's, so the tests after this one run on the captain's ten minutes again.
  await withBusiness(t.db, business, (scope) =>
    setStaffHandbackMinutes(scope, { minutes: 10, by: systemActor('staff-return-test') }),
  );
});

it('keeps Ben’s hold and his clock when a colleague’s message into his chat fails for good', async () => {
  // A fresh morning inside the desk's sociable hours, whatever the tests before it left the clock at.
  clock = new Date('2026-12-01T10:00:00Z').getTime();
  const c = await chat('+447700900408');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  later(2 * MINUTE);
  await c.benWrites(BEN);
  const hold = await c.held();
  later(MINUTE);
  await c.writes('Great, when can you come?');
  const [job] = await c.returnJobs();
  later(MINUTE);
  // A colleague's message takes the chat from Ben; the provider refuses it and the text that replaces it.
  c.providers.messaging.failNext('whatsapp', c.phone, 30008);
  const failed = await c.staffSends('I will sort it.', business.parties.owner);
  c.providers.messaging.clearFailures();
  expect(failed.outcome).toBe('failed');
  // Ben's hold is back as the same hold, so the clock queued under it still stands.
  expect(await c.held()).toMatchObject({
    held: true,
    by: partyActor(business.parties.operator),
    suggest: hold.suggest,
  });
  later(2 * MINUTE);
  await c.worker.runDue();
  await c.work();
  expect(c.toCustomer()).toEqual([FIRST, BEN]);
  const pending = (await c.returnJobs()).filter((j) => j.status === 'pending');
  expect(pending.map((j) => new Date(j.run_at).getTime())).toEqual([new Date(job!.run_at).getTime()]);
  later(10 * MINUTE);
  await c.worker.runDue();
  await c.work();
  expect(c.toCustomer()).toEqual([FIRST, BEN, SECOND]);
  expect(await c.held()).toEqual({ held: false, by: null });
});

it('waits again for a customer whose answer the provider later failed, and keeps the chat with the message that went', async () => {
  // A fresh morning inside the desk's sociable hours, whatever the tests before it left the clock at.
  clock = new Date('2026-12-02T10:00:00Z').getTime();
  const c = await chat('+447700900409');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  later(2 * MINUTE);
  await c.benWrites(BEN);
  later(MINUTE);
  await c.writes('Great, when can you come?');
  // Ben answers her, and the provider's receipt says that second message never arrived.
  later(MINUTE);
  await c.benWrites('Tomorrow morning suits us.');
  const hold = await c.held();
  expect(await c.failedForGood()).toMatchObject({ outcome: 'failed' });
  // His first message stands, so the chat stays his under the same hold.
  expect(await c.held()).toMatchObject({ held: true, suggest: hold.suggest });
  // The case's copy of the failed message answers nobody: when her wait runs out the AI answers her.
  later(MINUTE);
  await c.worker.runDue();
  await c.work();
  expect(c.toCustomer()).toEqual([FIRST, BEN, 'Tomorrow morning suits us.']);
  later(10 * MINUTE);
  await c.worker.runDue();
  await c.work();
  expect(c.toCustomer()).toEqual([FIRST, BEN, 'Tomorrow morning suits us.', SECOND]);
  expect(await c.held()).toEqual({ held: false, by: null });
});

it('does not put a message Ben sent before the chat had a case on it when the AI takes the chat back', async () => {
  // A fresh morning inside the desk's sociable hours, whatever the tests before it left the clock at.
  clock = new Date('2026-12-03T10:00:00Z').getTime();
  const c = await chat('+447700900410');
  await c.arrives('My kitchen tap drips all the time. NG9 2AB');
  later(MINUTE);
  await c.benWrites(BEN);
  await c.work();
  later(MINUTE);
  await c.writes('Great, when can you come?');
  later(11 * MINUTE);
  await c.worker.runDue();
  await c.work();
  const file = await c.caseFile();
  // It named no job when it went, so no case reads it as staff evidence; the customer still got it.
  expect(file.turns.some((turn) => turn.body === BEN)).toBe(false);
  expect(await c.held()).toEqual({ held: false, by: null });
  expect(c.toCustomer()).toEqual([BEN, SECOND]);
});

it('hydrates no staff words that named no job onto the returned case, even when it alone came back', async () => {
  clock = new Date('2026-12-06T12:00:00Z').getTime();
  const c = await chat('+447700900422');
  await c.arrives('My kitchen tap drips all the time. NG9 2AB');
  later(MINUTE);
  await c.benWrites(BEN);
  await c.work();
  later(MINUTE);
  await c.writes('Great, when can you come?');
  const [great] = await t.admin<{ id: string }>(
    "select id from turns where business_id = $1 and conversation_id = $2 and direction = 'inbound' order by occurred_at desc limit 1",
    [business.businessId, c.conversation()],
  );
  const [conversation] = await t.admin<{ party_id: string }>(
    'select party_id from conversations where business_id = $1 and id = $2',
    [business.businessId, c.conversation()],
  );
  const holdId = (await withBusiness(t.db, business, (scope) => latestTake(scope, c.conversation())))!.id;
  await withBusiness(t.db, business, (scope) =>
    appendEvent(scope, {
      type: 'turn.returned_to_desk',
      actor: systemActor('test'),
      subjectId: great!.id,
      payload: { holdId },
      idempotencyKey: `test:returned:${holdId}:${great!.id}`,
    }),
  );
  const file = await c.caseFile();
  file.turns = file.turns.filter((turn) => turn.body !== BEN);
  await withBusiness(t.db, business, (scope) =>
    landStaffHistoryOnReturn(scope, file, conversation!.party_id, [great!.id]),
  );
  expect(file.turns.some((turn) => turn.body === BEN)).toBe(false);
});

// The captain's choice (start the reminder clock from the handback that produced the answer): the reply's
// own record of what it was written for names the pickup; no model reading and no guess from the chat.
it('dates the reminder clock from the pickup of the message the reply was written for, and only for that reply', async () => {
  clock = new Date('2026-12-07T10:00:00Z').getTime();
  const c = await chat('+447700900423');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  later(MINUTE);
  await c.benWrites(BEN);
  later(MINUTE);
  await c.writes('Great, when can you come?');
  later(MINUTE);
  const releasedAt = now();
  await withBusiness(t.db, business, async (scope) => {
    await releaseThread(scope, {
      conversationId: c.conversation(),
      by: partyActor(business.parties.operator),
      at: releasedAt,
      idempotencyKey: randomUUID(),
    });
    await queueStaffReturnNow(scope, { conversationId: c.conversation(), at: releasedAt });
  });
  await c.worker.runDue();
  await c.work();
  const file = await c.caseFile();
  const reply = file.turns.findLast((turn) => turn.direction === 'outbound' && turn.body === SECOND)!;
  expect(reply.answers?.length).toBeGreaterThan(0);
  const clockOf = (turnId: string, sources?: string[]) =>
    withBusiness(t.db, business, (scope) => returnedBefore(scope, file, turnId, sources));
  expect((await clockOf(reply.id))?.toISOString()).toBe(releasedAt.toISOString());
  const after = (ms: number) => new Date(now().getTime() + ms).toISOString();
  // A reply that records no source and is given none is judged as it always was.
  file.turns.push({ ...reply, id: 'unsourced', answers: undefined, at: after(1) });
  expect(await clockOf('unsourced')).toBeNull();
  // A later reply naming the same message is no return reply: the first one went.
  file.turns.push({ ...reply, id: 'later', at: after(2) });
  expect(await clockOf('later')).toBeNull();
  // An approved draft names its source through the queue job: with the return reply not yet on the case it is the one.
  file.turns = file.turns.filter((turn) => turn.id !== reply.id && turn.id !== 'later');
  expect((await clockOf('unsourced', reply.answers))?.toISOString()).toBe(releasedAt.toISOString());
});

/** The open card that holds the AI's suggested reply for the chat. */
const suggestionCard = (conversationId: string) =>
  withBusiness(t.db, business, async (scope) => {
    const rows = await listOpenExceptions(scope);
    return rows.find((row) => row.kind === 'held' && row.conversationId === conversationId)!;
  });

// Part 4: "While staff have the chat, the AI writes a suggested reply on the desk and sends nothing." Ben
// may still send it: the approval runs the gate's transport guard against the reply it has itself reserved.
it('sends the AI’s suggested reply when Ben approves it while the draft is current', async () => {
  clock = new Date('2026-12-02T10:00:00Z').getTime();
  const c = await chat('+447700900411');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  later(2 * MINUTE);
  await c.benWrites(BEN);
  later(MINUTE);
  await c.writes('Great, when can you come?');
  expect(c.toCustomer()).toEqual([FIRST, BEN]);
  const card = await suggestionCard(c.conversation());
  const sent = await sendProposedReply(
    t.db,
    business,
    { row: card as never, by: partyActor(business.parties.operator), note: 'Send it', at: now() },
    { providers: c.providers, now },
  );
  expect(sent).toMatchObject({ outcome: 'sent' });
  expect(c.toCustomer()).toEqual([FIRST, BEN, SECOND]);
});

it('refuses the suggested reply once Ben has answered the customer himself', async () => {
  clock = new Date('2026-12-03T10:00:00Z').getTime();
  const c = await chat('+447700900412');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  later(2 * MINUTE);
  await c.benWrites(BEN);
  later(MINUTE);
  await c.writes('Great, when can you come?');
  const card = await suggestionCard(c.conversation());
  later(MINUTE);
  await c.benWrites('Ben again: I can come on Friday.');
  const sent = await sendProposedReply(
    t.db,
    business,
    { row: card as never, by: partyActor(business.parties.operator), note: 'Send it', at: now() },
    { providers: c.providers, now },
  );
  expect(sent).toMatchObject({ outcome: 'not_sent' });
  expect(c.toCustomer()).toEqual([FIRST, BEN, 'Ben again: I can come on Friday.']);
});

// Ben's own Take over is a choice, not the result of a message: his first Send failing does not give the
// chat back.
it('keeps a chat Ben took with Take over when his first message fails for good', async () => {
  clock = new Date('2026-12-04T10:00:00Z').getTime();
  const c = await chat('+447700900413');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  await withBusiness(t.db, business, (scope) =>
    takeThread(scope, {
      conversationId: c.conversation(),
      by: partyActor(business.parties.operator),
      at: now(),
      idempotencyKey: `test:take:${c.conversation()}`,
    }),
  );
  later(MINUTE);
  c.providers.messaging.failNext('whatsapp', c.phone, 30008);
  const failed = await c.staffSends('Ben here: on my way.');
  c.providers.messaging.clearFailures();
  expect(failed.outcome).toBe('failed');
  expect(await c.held()).toMatchObject({ held: true, by: partyActor(business.parties.operator) });
});

// The restored hold is still Ben's original one: when his own message then fails at the provider, the
// chat does not stay with an owner whose only send never went.
it('gives the chat back when Ben’s only message fails after a colleague’s failed send restored his hold', async () => {
  clock = new Date('2026-12-05T10:00:00Z').getTime();
  const c = await chat('+447700900414');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  later(MINUTE);
  await c.benWrites(BEN);
  later(MINUTE);
  const benWire = c.providers.messaging.sent.find((m) => m.body === BEN)!;
  c.providers.messaging.failNext('whatsapp', c.phone, 30008);
  expect((await c.staffSends('I will sort it.', business.parties.owner)).outcome).toBe('failed');
  c.providers.messaging.clearFailures();
  expect(await c.held()).toMatchObject({ held: true, by: partyActor(business.parties.operator) });
  later(MINUTE);
  c.providers.messaging.failNext('sms', c.phone, 30008);
  await deliveryReported(
    t.db,
    business,
    { deliveryId: benWire.id, status: 'failed', code: 63016 },
    { providers: c.providers, now },
  );
  c.providers.messaging.clearFailures();
  expect(await c.held()).toEqual({ held: false, by: null });
});

// The captain's choice (complete failed-send recovery): the pickup a failed Send's undo causes is
// recorded like any pickup, so a later look never replays the message, but it is flagged: it saves no
// promise and starts no reminder clock.
it('records a rollback pickup that saves no promise and resumes the waiting message once', async () => {
  clock = new Date('2026-12-05T14:00:00Z').getTime();
  const c = await chat('+447700900420');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  later(MINUTE);
  await c.benWrites(BEN);
  later(MINUTE);
  await c.writes('Great, when can you come?');
  const [waiting] = await t.admin<{ id: string }>(
    "select id from turns where business_id = $1 and conversation_id = $2 and direction = 'inbound' order by occurred_at desc limit 1",
    [business.businessId, c.conversation()],
  );
  later(MINUTE);
  const benWire = c.providers.messaging.sent.find((m) => m.body === BEN)!;
  c.providers.messaging.failNext('sms', c.phone, 30008);
  await deliveryReported(
    t.db,
    business,
    { deliveryId: benWire.id, status: 'failed', code: 63016 },
    { providers: c.providers, now },
  );
  c.providers.messaging.clearFailures();
  expect(await c.held()).toEqual({ held: false, by: null });
  await c.worker.runDue();
  const marks = () =>
    t.admin<{ payload: { holdId: string; rollback?: true } }>(
      "select payload from events where business_id = $1 and type = 'turn.returned_to_desk' and subject_id = $2",
      [business.businessId, waiting!.id],
    );
  expect(await marks()).toEqual([{ payload: { holdId: expect.any(String), rollback: true } }]);
  const [conversation] = await t.admin<{ party_id: string }>(
    'select party_id from conversations where business_id = $1 and id = $2',
    [business.businessId, c.conversation()],
  );
  expect(
    (await withBusiness(t.db, business, (scope) => threadHoldOfParty(scope, conversation!.party_id)))
      ?.returned,
  ).toBeUndefined();
  await c.work();
  expect(c.toCustomer().filter((body) => body === SECOND)).toHaveLength(1);
  expect(promise(await c.caseFile())).toBe(false);
});

// A receipt intake settled as one the AI does not answer (a recorded call, a prefiltered line) is no
// customer waiting: the clock must not take the chat from staff for it.
it('keeps the chat with staff when the waiting receipt is one the desk leaves alone', async () => {
  clock = new Date('2026-12-06T10:00:00Z').getTime();
  const c = await chat('+447700900415');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  later(MINUTE);
  await c.benWrites(BEN);
  later(MINUTE);
  await c.arrives('ok');
  await c.work();
  const [received] = await t.admin<{ id: string }>(
    "select id from turns where business_id = $1 and conversation_id = $2 and direction = 'inbound' order by occurred_at desc limit 1",
    [business.businessId, c.conversation()],
  );
  await withBusiness(t.db, business, (scope) =>
    appendEvent(scope, {
      type: 'turn.intake_settled',
      actor: systemActor('test'),
      subjectId: received!.id,
      payload: { outcome: 'skipped', reason: 'prefiltered' },
      idempotencyKey: `test:settled:${received!.id}`,
    }),
  );
  later(11 * MINUTE);
  await c.worker.runDue();
  await c.work();
  expect((await c.held()).held).toBe(true);
});

// Part 4 (the captain's "recheck for newer replies before sending the suggestion"): a staff reply that
// lands after the card is claimed and the gate has decided, but before the provider is called, still
// stops the draft. Only the gate's own check at transport can see it.
it('sends nothing of the suggestion when Ben’s reply lands between the claim and the provider', async () => {
  clock = new Date('2026-12-09T10:00:00Z').getTime();
  const c = await chat('+447700900416');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  later(2 * MINUTE);
  await c.benWrites(BEN);
  later(MINUTE);
  await c.writes('Great, when can you come?');
  const card = await suggestionCard(c.conversation());
  const wireBefore = c.providers.messaging.sent.length;
  const sent = await sendProposedReply(
    t.db,
    business,
    { row: card as never, by: partyActor(business.parties.operator), note: 'Send it', at: now() },
    {
      providers: c.providers,
      now,
      assertCurrent: async (scope, own) => {
        if (!own) return;
        const [reserved] = await scope.tx
          .select()
          .from(schema.turns)
          .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, own.turnId)));
        const [conversation] = await scope.tx
          .select({ partyId: schema.conversations.partyId })
          .from(schema.conversations)
          .where(
            and(
              eq(schema.conversations.businessId, scope.businessId),
              eq(schema.conversations.id, reserved!.conversationId),
            ),
          );
        const id = randomUUID();
        await scope.tx.insert(schema.turns).values({
          ...reserved!,
          id,
          status: 'sent',
          body: 'Ben again: Friday works.',
          occurredAt: new Date(now().getTime() + 1),
        });
        await appendEvent(scope, {
          type: 'turn.recorded',
          actor: partyActor(business.parties.operator),
          subjectId: id,
          payload: {
            conversationId: c.conversation(),
            direction: 'outbound',
            channel: reserved!.channel,
            sender: 'desk.human_reply',
          },
          idempotencyKey: `test:late-reply:${id}`,
          partyId: conversation!.partyId,
          channel: reserved!.channel,
        });
      },
    },
  );
  expect(sent).toMatchObject({ outcome: 'not_sent' });
  expect(c.providers.messaging.sent.length).toBe(wireBefore);
});

// A job the gate counts as live for the customer: accepted, with a lead on it.
const makeLive = (jobId: string, customerPartyId: string) =>
  withBusiness(t.db, business, async (scope) => {
    const [job] = await scope.tx
      .select({ stage: schema.jobs.stage })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await scope.tx.execute(
      sql`update jobs set stage = 'accepted', customer_party_id = ${customerPartyId} where id = ${jobId}`,
    );
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: systemActor('test'),
      subjectId: jobId,
      payload: { from: job!.stage, to: 'accepted' },
      idempotencyKey: `test:live:${jobId}`,
      jobId,
    });
    const [lead] = await scope.tx
      .select({ id: schema.assignments.id })
      .from(schema.assignments)
      .where(and(eq(schema.assignments.businessId, scope.businessId), eq(schema.assignments.jobId, jobId)));
    if (lead) return;
    const id = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: business.parties.contractor,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      subjectId: id,
      actor: systemActor('test'),
      payload: { jobId, contractorPartyId: business.parties.contractor, role: 'lead' },
      idempotencyKey: randomUUID(),
    });
  });

// Part 4 (covering reply): a message Ben sends with no job named answers the one job a chat is about,
// and no job's wait when the customer has two.
it('does not count a jobless staff message as an answer when the customer has two jobs', async () => {
  clock = new Date('2026-12-10T10:00:00Z').getTime();
  const c = await chat('+447700900417');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  const since = new Date(now().getTime() - 1);
  const [first] = await t.admin<{ job_id: string }>(
    "select job_id from turns where business_id = $1 and conversation_id = $2 and direction = 'inbound' limit 1",
    [business.businessId, c.conversation()],
  );
  const jobId = first!.job_id;
  expect(jobId).toBeTruthy();
  later(MINUTE);
  await c.benWrites(BEN);
  // With two live jobs the conversation writer names none (gate.ts); this chat's own send names its
  // job, so a jobless copy of it stands in and the job-bound original is set aside.
  const [ben] = await t.admin<{ id: string }>(
    "select id from turns where business_id = $1 and conversation_id = $2 and approver like 'party:%' limit 1",
    [business.businessId, c.conversation()],
  );
  const copyOfBen = (job: string | null, body: string, offset = 2000) =>
    withBusiness(t.db, business, async (scope) => {
      const [row] = await scope.tx
        .select()
        .from(schema.turns)
        .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, ben!.id)));
      const id = randomUUID();
      await scope.tx.insert(schema.turns).values({
        ...row!,
        id,
        jobId: job,
        deliveryId: null,
        body,
        occurredAt: new Date(since.getTime() + offset),
      });
      await appendEvent(scope, {
        type: 'turn.recorded',
        actor: systemActor('test'),
        subjectId: id,
        payload: {
          conversationId: c.conversation(),
          direction: 'outbound',
          channel: row!.channel,
          sender: 'desk.human_reply',
        },
        idempotencyKey: `test:copy:${id}`,
        ...(job ? { jobId: job } : {}),
      });
    });
  const read = () =>
    withBusiness(t.db, business, (scope) =>
      replyAfter(scope, c.conversation(), since, { jobId, except: ben!.id }),
    );
  await copyOfBen(null, 'Ben here: on my way.');
  expect(await read()).toBe('answered');
  // A second job on the chat: the jobless message may be about it.
  const other = await withBusiness(t.db, business, (scope) => newJob(scope, business));
  const [conversation] = await t.admin<{ party_id: string }>(
    'select party_id from conversations where business_id = $1 and id = $2',
    [business.businessId, c.conversation()],
  );
  await makeLive(jobId, conversation!.party_id);
  await makeLive(other, conversation!.party_id);
  // Staff already hold the chat, which the gate's live count once hid: its send still names no job.
  later(MINUTE);
  await c.benWrites('Ben here: both jobs are in hand.');
  const [latest] = await t.admin<{ job_id: string | null }>(
    "select job_id from turns where business_id = $1 and conversation_id = $2 and approver like 'party:%' order by occurred_at desc limit 1",
    [business.businessId, c.conversation()],
  );
  expect(latest!.job_id).toBeNull();
  await copyOfBen(other, 'About the other job.');
  expect(await read()).toBe('none');
  // Only one job left open: a message about the one that closed covers nothing waiting on the open one,
  // and a message about the open one covers no receipt that names no job (the captain's choice: that
  // message may be new work, so it keeps its wait).
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx.execute(sql`update jobs set stage = 'closed' where id = ${other}`);
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: systemActor('test'),
      subjectId: other,
      payload: { from: 'accepted', to: 'closed' },
      idempotencyKey: `test:closed:${other}`,
      jobId: other,
    });
  });
  const jobless = (since2: Date) =>
    withBusiness(t.db, business, (scope) => replyAfter(scope, c.conversation(), since2, { jobId: null }));
  await copyOfBen(other, 'About the finished job.', 600_000);
  expect(await jobless(new Date(since.getTime() + 300_000))).toBe('none');
  await copyOfBen(jobId, 'About the open job.', 700_000);
  expect(await jobless(new Date(since.getTime() + 300_000))).toBe('none');
  // With no open work left, a message about the finished job is no evidence for a message about new work.
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx.execute(sql`update jobs set stage = 'closed' where id = ${jobId}`);
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: systemActor('test'),
      subjectId: jobId,
      payload: { from: 'accepted', to: 'closed' },
      idempotencyKey: `test:closed:${jobId}`,
      jobId,
    });
  });
  expect(await jobless(new Date(since.getTime() + 500_000))).toBe('none');
  await copyOfBen(null, 'A general word.', 800_000);
  expect(await jobless(new Date(since.getTime() + 500_000))).toBe('answered');
});

// Part 4 (save-on-return): only the customer message the handback resumed is read as the return, so the
// narrow promise write is allowed on a message written during the hold and on no later one.
it('marks as returned only the message the handback resumed, never a later ordinary one', async () => {
  clock = new Date('2026-12-11T10:00:00Z').getTime();
  const c = await chat('+447700900418');
  const returnedFor = async () => {
    const [conversation] = await t.admin<{ party_id: string }>(
      'select party_id from conversations where business_id = $1 and id = $2',
      [business.businessId, c.conversation()],
    );
    return (await withBusiness(t.db, business, (scope) => threadHoldOfParty(scope, conversation!.party_id)))
      ?.returned;
  };
  const lastInbound = async () =>
    (
      await t.admin<{ id: string }>(
        "select id from turns where business_id = $1 and conversation_id = $2 and direction = 'inbound' order by occurred_at desc limit 1",
        [business.businessId, c.conversation()],
      )
    )[0]!.id;
  const release = () =>
    withBusiness(t.db, business, (scope) =>
      releaseThread(scope, {
        conversationId: c.conversation(),
        by: partyActor(business.parties.operator),
        at: now(),
        idempotencyKey: randomUUID(),
      }),
    );
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  later(MINUTE);
  await c.benWrites(BEN);
  // Released with nobody waiting, then she writes: nothing was resumed.
  later(MINUTE);
  await release();
  expect(await returnedFor()).toBeUndefined();
  later(MINUTE);
  await c.writes('Thanks, one more thing: the tap is in the bathroom.');
  expect(await returnedFor()).toBeUndefined();

  // She waits, Ben answers her himself, then lets go: nothing is left to resume.
  later(MINUTE);
  await c.benWrites('Ben here: noted.');
  later(MINUTE);
  await c.writes('Can you do Friday?');
  later(MINUTE);
  await c.benWrites('Friday is fine.');
  later(MINUTE);
  await release();
  expect(await returnedFor()).toBeUndefined();

  // He answers again, she waits, and the release resumes that message: it alone is the return.
  later(MINUTE);
  await c.writes('Thanks.');
  later(MINUTE);
  await c.benWrites('Ben here: one more thing.');
  later(MINUTE);
  await c.writes('Great, when can you come?');
  const waiting = await lastInbound();
  // A newer message the return does not resume (as a call recorded for history is) must not take its place.
  later(MINUTE);
  await c.writes('Also, is Friday morning free?');
  const newer = await lastInbound();
  await withBusiness(t.db, business, (scope) =>
    appendEvent(scope, {
      type: 'turn.intake_settled',
      actor: systemActor('test'),
      subjectId: newer,
      payload: { outcome: 'skipped', reason: 'call' },
      idempotencyKey: `test:settled:${newer}`,
    }),
  );
  later(MINUTE);
  await release();
  await withBusiness(t.db, business, (scope) =>
    queueStaffReturnNow(scope, { conversationId: c.conversation(), at: now() }),
  );
  expect(await returnedFor()).toBeUndefined();
  await c.worker.runDue();
  expect(await returnedFor()).toEqual([waiting]);
  // The desk's read settles them: a message that comes after is an ordinary one.
  await c.work();
  expect(await returnedFor()).toBeUndefined();
});

// A recorded call is landed on the case as history and settled as `call`: on Release the chat answers
// the real text written after it, not the call.
it('answers the text written after a recorded call when Ben presses Release', async () => {
  clock = new Date('2026-12-12T10:00:00Z').getTime();
  const c = await chat('+447700900419');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  later(MINUTE);
  await c.benWrites(BEN);
  later(MINUTE);
  await c.writes('Great, when can you come?');
  const [recorded] = await t.admin<{ id: string }>(
    "select id from turns where business_id = $1 and conversation_id = $2 and direction = 'inbound' order by occurred_at desc limit 1",
    [business.businessId, c.conversation()],
  );
  later(MINUTE);
  await c.writes('And can you bring a ladder?');
  await withBusiness(t.db, business, (scope) =>
    appendEvent(scope, {
      type: 'turn.intake_settled',
      actor: systemActor('test'),
      subjectId: recorded!.id,
      payload: { outcome: 'skipped', reason: 'call' },
      idempotencyKey: `test:settled:${recorded!.id}`,
    }),
  );
  later(MINUTE);
  const back = await withBusiness(t.db, business, async (scope) => {
    await releaseThread(scope, {
      conversationId: c.conversation(),
      by: partyActor(business.parties.operator),
      at: now(),
      idempotencyKey: randomUUID(),
    });
    return queueStaffReturnNow(scope, { conversationId: c.conversation(), at: now() });
  });
  expect(back.queued).toBe(1);
  await c.worker.runDue();
  await c.work();
  expect(c.toCustomer()).toEqual([FIRST, BEN, SECOND]);
});

// Review error 1: a conversation-level Send names no job while the customer has two live ones, so its words
// are not copied onto either job's case, and a copy already there is not the evidence of a return.
it('keeps an unassigned staff message off the case while two jobs are live, on Send and on handback', async () => {
  clock = new Date('2026-12-08T10:00:00Z').getTime();
  const c = await chat('+447700900424');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  const [first] = await t.admin<{ job_id: string }>(
    "select job_id from turns where business_id = $1 and conversation_id = $2 and direction = 'inbound' limit 1",
    [business.businessId, c.conversation()],
  );
  const [conversation] = await t.admin<{ party_id: string }>(
    'select party_id from conversations where business_id = $1 and id = $2',
    [business.businessId, c.conversation()],
  );
  const other = await withBusiness(t.db, business, (scope) => newJob(scope, business));
  await makeLive(first!.job_id, conversation!.party_id);
  await makeLive(other, conversation!.party_id);
  later(MINUTE);
  const words = 'Ben here: I will fit it on the first visit.';
  await c.benWrites(words);
  const [sent] = await t.admin<{ id: string; job_id: string | null }>(
    'select id, job_id from turns where business_id = $1 and conversation_id = $2 and body = $3',
    [business.businessId, c.conversation(), words],
  );
  expect(sent!.job_id).toBeNull();
  // Send: the case does not take the words as its own.
  expect((await c.caseFile()).turns.some((turn) => turn.body === words)).toBe(false);
  // An earlier copy of the same words on the case, as an older Send left it: handback removes it.
  const [row] = await t.admin<{ id: string }>(
    'select id from case_files where business_id = $1 and conversation_id = $2',
    [business.businessId, c.conversation()],
  );
  await withBusiness(t.db, business, async (scope) => {
    const stored = (await loadCaseFile(scope, row!.id))!;
    const inbound = stored.file.turns[0]!;
    stored.file.turns.push({
      ...inbound,
      id: sent!.id,
      at: now().toISOString(),
      direction: 'outbound',
      body: words,
      runId: sent!.id,
      approver: partyActor(business.parties.operator),
    });
    await saveCaseFile(scope, stored, { by: systemActor('test'), now: now() });
  });
  later(MINUTE);
  await c.writes('Great, when can you come?');
  later(MINUTE);
  await withBusiness(t.db, business, async (scope) => {
    await releaseThread(scope, {
      conversationId: c.conversation(),
      by: partyActor(business.parties.operator),
      at: now(),
      idempotencyKey: randomUUID(),
    });
    await queueStaffReturnNow(scope, { conversationId: c.conversation(), at: now() });
  });
  await c.worker.runDue();
  expect((await c.caseFile()).turns.some((turn) => turn.body === words)).toBe(false);
});

// Review error 2: a second text after Release is read with the returned one as one burst; the approved
// draft carries every message it was written for, so the pickup of the first dates the reminder clock.
it('carries the returned message through an approved draft of a burst, so the reminders start from the handback', async () => {
  clock = new Date('2026-12-09T10:00:00Z').getTime();
  const c = await chat('+447700900425');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  later(MINUTE);
  await c.benWrites(BEN);
  later(MINUTE);
  await c.writes('Great, when can you come?');
  const [returned] = await t.admin<{ id: string }>(
    "select id from turns where business_id = $1 and conversation_id = $2 and direction = 'inbound' order by occurred_at desc limit 1",
    [business.businessId, c.conversation()],
  );
  later(MINUTE);
  const releasedAt = now();
  await withBusiness(t.db, business, async (scope) => {
    await releaseThread(scope, {
      conversationId: c.conversation(),
      by: partyActor(business.parties.operator),
      at: releasedAt,
      idempotencyKey: randomUUID(),
    });
    await queueStaffReturnNow(scope, { conversationId: c.conversation(), at: releasedAt });
  });
  // The second text lands before the desk reads the returned one again; every reply now waits for Ben.
  later(MINUTE);
  await c.arrives('And can you bring a ladder?');
  const key = autonomySettingKey('send_message', null);
  const setLevel = (value: 'approve' | 'auto') =>
    withBusiness(t.db, business, (scope) => writeSetting(scope, { key, value, by: systemActor('test') }));
  await setLevel('approve');
  try {
    await c.worker.runDue();
    await c.work();
  } finally {
    await setLevel('auto');
  }
  const card = await suggestionCard(c.conversation());
  later(MINUTE);
  const approved = await sendProposedReply(
    t.db,
    business,
    { row: card as never, by: partyActor(business.parties.operator), note: 'Send it', at: now() },
    { providers: c.providers, now },
  );
  expect(approved).toMatchObject({ outcome: 'sent' });
  const file = await c.caseFile();
  const [nudge] = await t.admin<{ payload: { sourceTurnIds?: string[]; fromTurnId: string } }>(
    "select payload from queue.jobs where business_id = $1 and type = 'lead.nudges.start' and payload->>'caseFileId' = $2",
    [business.businessId, file.id],
  );
  expect(nudge!.payload.sourceTurnIds).toContain(returned!.id);
  expect(
    (
      await withBusiness(t.db, business, (scope) =>
        returnedBefore(scope, file, nudge!.payload.fromTurnId, nudge!.payload.sourceTurnIds),
      )
    )?.toISOString(),
  ).toBe(releasedAt.toISOString());
});

// Review round 5: a staff message naming no job is never staff evidence for any case, whatever the jobs
// live later. It went out while A and B were live; B then closed; A's handback gives A no promise.
it('gives a job no promise from a message sent while two jobs were live, after one of them closes', async () => {
  clock = new Date('2026-12-13T10:00:00Z').getTime();
  const c = await chat('+447700900426');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  const [first] = await t.admin<{ job_id: string }>(
    "select job_id from turns where business_id = $1 and conversation_id = $2 and direction = 'inbound' limit 1",
    [business.businessId, c.conversation()],
  );
  const [conversation] = await t.admin<{ party_id: string }>(
    'select party_id from conversations where business_id = $1 and id = $2',
    [business.businessId, c.conversation()],
  );
  const other = await withBusiness(t.db, business, (scope) => newJob(scope, business));
  await makeLive(first!.job_id, conversation!.party_id);
  await makeLive(other, conversation!.party_id);
  later(MINUTE);
  const words = 'Ben here: I will fit it on the first visit.';
  await c.benWrites(words);
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx.execute(sql`update jobs set stage = 'closed' where id = ${other}`);
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: systemActor('test'),
      subjectId: other,
      payload: { from: 'accepted', to: 'closed' },
      idempotencyKey: `test:closed:${other}`,
      jobId: other,
    });
  });
  later(MINUTE);
  await c.writes('Great, when can you come?');
  later(MINUTE);
  await withBusiness(t.db, business, async (scope) => {
    await releaseThread(scope, {
      conversationId: c.conversation(),
      by: partyActor(business.parties.operator),
      at: now(),
      idempotencyKey: randomUUID(),
    });
    await queueStaffReturnNow(scope, { conversationId: c.conversation(), at: now() });
  });
  await c.worker.runDue();
  await c.work();
  const file = await c.caseFile();
  expect(file.turns.some((turn) => turn.body === words)).toBe(false);
  expect(promise(file)).toBe(false);
});

it('drops an older copy of a staff message that named no job from the case the desk reads, wherever it sits', async () => {
  clock = new Date('2026-12-13T10:00:00Z').getTime();
  const c = await chat('+447700900427');
  await c.writes('My kitchen tap drips all the time. NG9 2AB');
  const [first] = await t.admin<{ job_id: string }>(
    "select job_id from turns where business_id = $1 and conversation_id = $2 and direction = 'inbound' limit 1",
    [business.businessId, c.conversation()],
  );
  const [conversation] = await t.admin<{ party_id: string }>(
    'select party_id from conversations where business_id = $1 and id = $2',
    [business.businessId, c.conversation()],
  );
  const other = await withBusiness(t.db, business, (scope) => newJob(scope, business));
  await makeLive(first!.job_id, conversation!.party_id);
  await makeLive(other, conversation!.party_id);
  later(MINUTE);
  const words = 'Ben here: I will fit it on the first visit.';
  await c.benWrites(words);
  const [sent] = await t.admin<{ id: string; job_id: string | null }>(
    'select id, job_id from turns where business_id = $1 and conversation_id = $2 and body = $3',
    [business.businessId, c.conversation(), words],
  );
  expect(sent!.job_id).toBeNull();
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx.execute(sql`update jobs set stage = 'closed' where id = ${other}`);
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: systemActor('test'),
      subjectId: other,
      payload: { from: 'accepted', to: 'closed' },
      idempotencyKey: `test:closed:${other}`,
      jobId: other,
    });
  });
  // An older copy of the words sits on the case, as an earlier Send left it.
  const [row] = await t.admin<{ id: string }>(
    'select id from case_files where business_id = $1 and conversation_id = $2',
    [business.businessId, c.conversation()],
  );
  await withBusiness(t.db, business, async (scope) => {
    const stored = (await loadCaseFile(scope, row!.id))!;
    const inbound = stored.file.turns[0]!;
    stored.file.turns.splice(1, 0, {
      ...inbound,
      id: sent!.id,
      at: now().toISOString(),
      direction: 'outbound',
      body: words,
      runId: sent!.id,
      approver: partyActor(business.parties.operator),
    });
    await saveCaseFile(scope, stored, { by: systemActor('test'), now: now() });
  });
  const read = await withBusiness(t.db, business, async (scope) => {
    const stored = (await loadCaseFile(scope, row!.id))!;
    expect(stored.file.turns.some((turn) => turn.body === words)).toBe(true);
    await dropJoblessStaffCopies(scope, stored.file);
    return stored.file;
  });
  expect(read.turns.map((turn) => turn.direction)).toEqual(['inbound', 'outbound']);
  expect(read.turns.some((turn) => turn.body === words)).toBe(false);
});
