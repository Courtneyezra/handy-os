/**
 * The waiting notice: Ben is told, once, when a card that blocks a customer has waited on his desk,
 * and the owner after longer (packages/comms/src/waiting-notice.ts).
 *
 * Played as the production worker plays it: the cards are put on the queue's clock, the queue runs
 * what has come due, and the notice leaves through the one gate. The embedded test Postgres with its
 * two seeded businesses and the fake providers: nothing is spent. Everyone here is invented, on
 * Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CommsSettingError,
  readWaitingNoticeSettings,
  receiveMessage,
  scheduleWaitingNotices,
  setSenderSwitch,
  setWaitingNoticeSetting,
} from '@handy-os/comms';
import { createFakeProviders, setTestSetting, type FakeProviders } from '@handy-os/comms/testing';
import { APPROVED_TEMPLATES, exceptionKey, partyActor, systemActor } from '@handy-os/contracts';
import { enqueueJob, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  raiseCommunicationRecovery,
  raiseException,
  raisePaidWithoutDate,
  resolveException,
  type OpenException,
} from '@handy-os/desk';
import { addressesOfParty } from '@handy-os/identity';
import { createFakePaymentProvider } from '@handy-os/money';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

let t: TestDatabase;
let business: SeededBusiness;
let other: SeededBusiness;
let providers: FakeProviders;

const by = systemActor('test');
const MINUTE = 60_000;
const BEN = '+447700900801';
const OWNER = '+447700900802';
const ORIGIN = 'https://desk.example.invalid';
/** A Wednesday in November: UK time is UTC, and 10:00 is well inside contact hours (08:00 to 20:00). */
const MORNING = new Date('2026-11-04T10:00:00Z');
let clock = MORNING.getTime();
const now = () => new Date(clock);
const at = (iso: string) => void (clock = new Date(iso).getTime());
const pass = (ms: number) => void (clock += ms);
let serial = 810;
const within = <T>(fn: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, fn);

beforeAll(async () => {
  t = await realPostgres();
  const seeded = await seedTestBusinesses(t.db);
  business = seeded.first;
  other = seeded.second;
  providers = createFakeProviders();
  await setTestSetting(t.db, business, 'call.ben_e164', BEN, MORNING);
  await setTestSetting(t.db, business, 'app.public_origin', ORIGIN, MORNING);
  await within((scope) => setWaitingNoticeSetting(scope, 'desk.waiting_notice.owner_e164', OWNER, by));
}, 180_000);
afterAll(() => t.close());

/** What production does every few seconds, then the queue runs whatever has come due. */
async function tick() {
  await within((scope) => scheduleWaitingNotices(scope, now()));
  return createWorker({
    db: t.db,
    clock: now,
    handlers: queueHandlers({
      db: t.db,
      providers,
      comms: { providers, now },
      payments: createFakePaymentProvider(),
    }),
  }).runDue();
}

const sentTo = (to: string) => providers.messaging.sent.filter((message) => message.to === to);
const count = () => ({ ben: sentTo(BEN).length, owner: sentTo(OWNER).length });

/** A customer writes in and the lead agent's reply is held for Ben: the card approval mode raises. */
async function heldDraft(): Promise<{ card: OpenException<'held'>; phone: string; words: string }> {
  const phone = `+447700900${serial++}`;
  const words = `Can you fit a cat flap in a uPVC door ${randomUUID().slice(0, 8)}?`;
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: words,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  const card = await within((scope) =>
    raiseCommunicationRecovery(scope, {
      jobId: null,
      conversationId: arrived.conversationId,
      sourceId: `proposal:${arrived.turnId}`,
      failureKind: 'unresolved_hold',
      turnId: arrived.turnId,
      itemId: `send_proposed:${arrived.turnId}`,
      by,
      at: now(),
    }),
  );
  return { card, phone, words };
}

const approve = (card: OpenException) =>
  within((scope) =>
    resolveException(scope, {
      key: card.key,
      resolution: 'approved',
      by: partyActor(business.parties.operator),
      at: now(),
    }),
  );

describe('the waiting notice', () => {
  it('tells Ben once when a held draft has waited five minutes, with a link and nothing of the customer', async () => {
    at('2026-11-04T10:00:00Z');
    const before = count();
    const { card, phone, words } = await heldDraft();
    await tick();
    pass(4 * MINUTE);
    await tick();
    expect(count()).toEqual(before);

    pass(MINUTE);
    await tick();
    expect(count()).toEqual({ ben: before.ben + 1, owner: before.owner });
    const notice = sentTo(BEN).at(-1)!;
    expect(notice.channel).toBe('whatsapp');
    expect(notice.body).toBe(
      `Hi Test, a customer thread is waiting on you: ${ORIGIN}/desk/needs. Open the desk to pick it up.`,
    );
    expect('template' in notice && notice.template).toEqual({
      id: APPROVED_TEMPLATES.desk_approver_chase_v1!.id,
      variables: { '1': 'Test', '2': `${ORIGIN}/desk/needs` },
    });
    // Never the customer's words or number, and nothing of it reaches the customer.
    expect(notice.body).not.toContain(phone);
    expect(notice.body).not.toContain(words);
    expect(sentTo(phone)).toEqual([]);
    // The number in the setting is now Ben's own, on his staff party.
    expect(
      (await within((scope) => addressesOfParty(scope, business.parties.operator))).map((a) => a.value),
    ).toContain(BEN);

    // One notice for the card, however often the clock is read.
    pass(2 * MINUTE);
    await tick();
    await tick();
    expect(sentTo(BEN)).toHaveLength(before.ben + 1);
    await approve(card);
  });

  it('sends nothing when Ben approves the draft first', async () => {
    at('2026-11-04T11:00:00Z');
    const { card } = await heldDraft();
    await tick();
    pass(3 * MINUTE);
    await approve(card);
    const before = count();
    pass(60 * MINUTE);
    await tick();
    expect(count()).toEqual(before);
  });

  it('tells the owner after twenty minutes when the card is still open, and not once Ben has dealt with it', async () => {
    at('2026-11-04T12:00:00Z');
    const before = count();
    const { card, phone } = await heldDraft();
    const dealt = await heldDraft();
    await tick();
    pass(6 * MINUTE);
    await tick();
    expect(count()).toEqual({ ben: before.ben + 2, owner: before.owner });
    await approve(dealt.card);

    pass(13 * MINUTE);
    await tick();
    expect(count().owner).toBe(before.owner);
    pass(MINUTE);
    await tick();
    // One escalation: the card Ben closed raises none.
    expect(count()).toEqual({ ben: before.ben + 2, owner: before.owner + 1 });
    const notice = sentTo(OWNER).at(-1)!;
    expect(notice.body).toBe(
      `Hi Test, a customer thread has been waiting on Ben and he has not picked it up: ${ORIGIN}/desk/needs. It needs a look.`,
    );
    expect('template' in notice && notice.template && notice.template.id).toBe(
      APPROVED_TEMPLATES.desk_owner_escalation_v1!.id,
    );
    expect(notice.body).not.toContain(phone);
    pass(30 * MINUTE);
    await tick();
    expect(count()).toEqual({ ben: before.ben + 2, owner: before.owner + 1 });
    await approve(card);
  });

  it('waits for contact hours to reopen: a draft held at night is chased after eight', async () => {
    at('2026-11-04T21:30:00Z');
    const before = count();
    const { card } = await heldDraft();
    await tick();
    pass(60 * MINUTE);
    await tick();
    at('2026-11-05T07:59:00Z');
    await tick();
    at('2026-11-05T08:04:00Z');
    await tick();
    expect(count()).toEqual(before);

    at('2026-11-05T08:05:00Z');
    await tick();
    expect(count()).toEqual({ ben: before.ben + 1, owner: before.owner });
    at('2026-11-05T08:20:00Z');
    await tick();
    expect(count()).toEqual({ ben: before.ben + 1, owner: before.owner + 1 });
    await approve(card);
  });

  it('counts only contact hours for a draft held just before close', async () => {
    at('2026-11-05T19:57:00Z');
    const before = count();
    const { card } = await heldDraft();
    await tick();
    at('2026-11-05T20:30:00Z');
    await tick();
    expect(count()).toEqual(before);
    // Three minutes before close and two after opening.
    at('2026-11-06T08:02:00Z');
    await tick();
    expect(count().ben).toBe(before.ben + 1);
    await approve(card);
  });

  it('chases only a card that blocks a customer', async () => {
    at('2026-11-06T10:00:00Z');
    const before = count();
    // A paid job with no date is Ben's to sort, but no customer thread is waiting on a reply.
    await within((scope) => raisePaidWithoutDate(scope, { jobId: business.jobId, by, at: now() }));
    pass(60 * MINUTE);
    await tick();
    expect(count()).toEqual(before);
  });

  it('sends nothing while the sender is switched off, and nothing for another business', async () => {
    at('2026-11-06T12:00:00Z');
    const before = providers.messaging.sent.length;
    await within((scope) => setSenderSwitch(scope, 'system.staff_notice', false, by));
    try {
      const { card } = await heldDraft();
      pass(30 * MINUTE);
      await tick();
      expect(providers.messaging.sent).toHaveLength(before);
      await approve(card);
    } finally {
      await within((scope) => setSenderSwitch(scope, 'system.staff_notice', true, by));
    }
    expect(await withBusiness(t.db, other, (scope) => scheduleWaitingNotices(scope, now()))).toBe(0);
  });

  it('reads its waits from settings, and keeps Ben before the owner', async () => {
    expect(await within(readWaitingNoticeSettings)).toEqual({
      approverMinutes: 5,
      ownerMinutes: 20,
      ownerPhone: OWNER,
    });
    const set = (key: string, value: unknown) =>
      within((scope) => setWaitingNoticeSetting(scope, key, value, by));
    await expect(set('desk.waiting_notice.approver_minutes', 20)).rejects.toBeInstanceOf(CommsSettingError);
    await expect(set('desk.waiting_notice.owner_minutes', 5)).rejects.toBeInstanceOf(CommsSettingError);
    await expect(set('desk.waiting_notice.owner_e164', 'not a number')).rejects.toBeInstanceOf(
      CommsSettingError,
    );
    await expect(set('call.ben_e164', BEN)).rejects.toBeInstanceOf(CommsSettingError);
    try {
      await set('desk.waiting_notice.approver_minutes', 2);
      at('2026-11-06T14:00:00Z');
      const before = count();
      const { card } = await heldDraft();
      pass(2 * MINUTE);
      await tick();
      expect(count().ben).toBe(before.ben + 1);
      await approve(card);
    } finally {
      await set('desk.waiting_notice.approver_minutes', 5);
    }
  });

  // The accepted plan for extra work found on site: "Alert Ben at once with the approved template
  // `desk_approver_chase_v1`; today's 5-minute wait does not apply here."
  async function foundWorkCard() {
    const extraWorkId = randomUUID();
    return within(async (scope) => {
      const raised = await raiseException(scope, {
        jobId: business.jobId,
        kind: 'found_work',
        reason: 'no_price',
        context: { extraWorkId },
        key: exceptionKey.foundWork(extraWorkId),
        by,
        at: now(),
      });
      await enqueueJob(
        scope,
        { type: 'extra.alert', payload: { exceptionId: raised.id }, dedupeKey: `extra.alert:${raised.id}` },
        now(),
      );
      return exceptionKey.foundWork(extraWorkId);
    });
  }
  const close = (key: string) =>
    within((scope) =>
      resolveException(scope, {
        key,
        resolution: 'cleared',
        by: partyActor(business.parties.operator),
        at: now(),
      }),
    );

  it('tells Ben at once of extra work a handyman is waiting on', async () => {
    at('2026-11-09T10:00:00Z');
    const before = count();
    const key = await foundWorkCard();
    await tick();
    expect(count()).toEqual({ ben: before.ben + 1, owner: before.owner });
    expect(sentTo(BEN).at(-1)!.body).toBe(
      `Hi Test, a customer thread is waiting on you: ${ORIGIN}/desk/needs. Open the desk to pick it up.`,
    );
    pass(30 * MINUTE);
    await tick();
    expect(count()).toEqual({ ben: before.ben + 1, owner: before.owner });
    await close(key);
  });

  it('holds an extra’s alert raised at night until contact hours open', async () => {
    at('2026-11-09T21:30:00Z');
    const before = count();
    const key = await foundWorkCard();
    await tick();
    at('2026-11-10T07:59:00Z');
    await tick();
    expect(count()).toEqual(before);
    at('2026-11-10T08:00:00Z');
    await tick();
    expect(count()).toEqual({ ben: before.ben + 1, owner: before.owner });
    await close(key);
  });
});
