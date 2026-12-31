/**
 * Intent: HAO-1774 part operate-live. Operate shows Ben what needs a person from the commitment record
 * and lets him take it, hand it on or record a decision, each through `approvals.decide` and the desk's
 * own resolve and reassign, with the chat of a complaint quiet until he acts, and no card on his list for
 * a reason outside the rulebook's short list.
 *
 * An embedded Postgres with two businesses, a stub login and the real app. Every person is invented.
 */
import {
  API_ROUTES,
  BUSINESS_HEADER,
  exceptionKey,
  OperateAccepted,
  OperateView,
  systemActor,
} from '@handy-os/contracts';
import { conversationControl } from '@handy-os/comms';
import { raiseComplaint, raiseEscalation, raiseException } from '@handy-os/desk';
import { routineWorkReachedBen } from '@handy-os/evals';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { benEntries, readCommitments, syncCommitments } from '@handy-os/orchestration';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';

const NOW = new Date('2026-12-30T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('operate-test');
const LOGINS = ['ben', 'handyman'] as const;

let t: TestDatabase;
let seeded: SeededBusinesses;
let complaintId: string;
let escalationId: string;
let routineId: string;
let receiptId: string;

const app = () =>
  createApp({
    photos: memoryObjectStore(),
    auth: {
      db: t.db,
      now: () => NOW,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider(
        Object.fromEntries(
          LOGINS.map((login) => [
            login,
            { provider: 'clerk', subject: `user_${login}`, expiresAt: new Date('2027-01-31T00:00:00Z') },
          ]),
        ),
      ),
    },
  });

const call = (as: (typeof LOGINS)[number], path: string, body?: unknown) =>
  app().request(`${ORIGIN}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: seeded.first.businessId,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const read = async () => {
  const response = await call('ben', API_ROUTES.deskOperate.path);
  expect(response.status).toBe(200);
  return OperateView.parse(await response.json());
};
const command = (
  route: 'deskOperateAccept' | 'deskOperateHandOn' | 'deskOperateDecide',
  commitmentId: string,
  body: unknown,
  as: (typeof LOGINS)[number] = 'ben',
) => call(as, API_ROUTES[route].path.replace(':commitmentId', commitmentId), body);

const commitmentOf = async (cardId: string) =>
  withBusiness(t.db, seeded.first, async (scope) =>
    (await readCommitments(scope)).find((r) => r.sourceKey === `card:${cardId}`)!,
  );
const control = () =>
  withBusiness(t.db, seeded.first, (scope) => conversationControl(scope, seeded.first.conversationId));
const eventsOf = async (subjectId: string) =>
  (
    await t.admin<{ type: string; actor: string }>(
      `select type, actor from events where subject_id = $1 order by seq`,
      [subjectId],
    )
  ).map((e) => `${e.type} by ${e.actor.split(':')[0]}`);

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await linkLogin(scope, {
      partyId: seeded.first.parties.operator,
      provider: 'clerk',
      subject: 'user_ben',
      by,
    });
    await linkLogin(scope, {
      partyId: seeded.first.parties.contractor,
      provider: 'clerk',
      subject: 'user_handyman',
      by,
    });
    complaintId = (
      await raiseComplaint(scope, {
        jobId: seeded.first.jobId,
        conversationId: seeded.first.conversationId,
        subjectId: seeded.first.jobId,
        by,
        at: NOW,
      })
    ).id;
    escalationId = (
      await raiseEscalation(scope, {
        conversationId: seeded.first.conversationId,
        subjectId: 'turn-operate-1',
        escalations: ['legal'],
        by,
        at: NOW,
      })
    ).id;
    routineId = (
      await raiseException(scope, {
        jobId: seeded.first.jobId,
        kind: 'held',
        reason: 'lead_flag_x',
        context: {},
        key: `held:operate:${seeded.first.jobId}`,
        by,
        at: NOW,
      })
    ).id;
    receiptId = (
      await raiseException(scope, {
        jobId: seeded.first.jobId,
        kind: 'receipt_to_check',
        reason: 'receipt',
        context: { documentId: '00000000-0000-4000-8000-0000000000a1' },
        key: exceptionKey.receiptToCheck('00000000-0000-4000-8000-0000000000a1'),
        by,
        at: NOW,
      })
    ).id;
    await syncCommitments(scope, NOW);
  });
}, 120_000);
afterAll(() => t.close());

describe('Operate, read through the API', () => {
  it('lists the complaint and the legal escalation, and counts what stays on today’s desk', async () => {
    const view = await read();
    expect(view.items.map((i) => [i.kind, i.reason, i.rule]).sort()).toEqual([
      ['complaint', 'complaint', 'H1'],
      ['escalation', 'legal', 'H1'],
    ]);
    // The held card and the receipt are Ben's but not a kind Operate decides yet.
    expect(view.onTodaysDesk).toBe(2);
    expect(view.business).toBe(seeded.first.businessId);
    expect(view.items.every((i) => i.obligation.accountableRole === 'operator')).toBe(true);
    for (const item of view.items)
      expect(item.actions.map((a) => a.id)).toEqual(['accept', 'hand_on', 'decide']);
  });

  it('pauses the complaint chat and keeps the suggested reply out until Ben acts', async () => {
    const view = await read();
    const complaint = view.items.find((i) => i.kind === 'complaint')!;
    const escalation = view.items.find((i) => i.kind === 'escalation')!;
    expect(complaint).toMatchObject({ handyPaused: true, suggestionHidden: true });
    expect(escalation).toMatchObject({ handyPaused: false, suggestionHidden: false });
    expect((await control()).control).toBe('human');
    // The view has a fixed shape: no field can carry the desk's suggested words.
    expect(Object.keys(complaint).sort()).toEqual(
      [
        'actions',
        'assignee',
        'commitmentId',
        'handyPaused',
        'kind',
        'nextStep',
        'obligation',
        'reason',
        'rule',
        'suggestionHidden',
      ].sort(),
    );
  });

  it('refuses a handyman, who has no desk', async () => {
    expect((await call('handyman', API_ROUTES.deskOperate.path)).status).toBe(403);
    const mine = await commitmentOf(complaintId);
    expect((await command('deskOperateDecide', mine.id, { note: 'x' }, 'handyman')).status).toBe(403);
  });
});

describe('Operate, the red line: no routine work reaches Ben', () => {
  it('names the held card and the receipt as outside the short list, and not the complaint or the escalation', async () => {
    const entries = await withBusiness(t.db, seeded.first, (scope) => benEntries(scope));
    const failures = routineWorkReachedBen(entries.map((e) => ({ id: e.card.id, ...e.asked })));
    expect(failures.map((f) => f.id).sort()).toEqual([routineId, receiptId].sort());
    expect((await read()).routineReachedBen).toBe(2);
  });
});

describe('Operate, the three commands', () => {
  it('takes a card: Ben holds it, through the commitment record, and the take is not offered again', async () => {
    const mine = await commitmentOf(escalationId);
    const response = await command('deskOperateAccept', mine.id, {});
    expect(response.status).toBe(200);
    expect(OperateAccepted.parse(await response.json())).toEqual({
      commitmentId: mine.id,
      outcome: 'accepted',
    });
    const after = await commitmentOf(escalationId);
    expect(after).toMatchObject({ holderPartyId: seeded.first.parties.operator, state: 'taken' });
    expect(await eventsOf(mine.id)).toContain('commitment.acknowledged by party');
    const item = (await read()).items.find((i) => i.commitmentId === mine.id)!;
    expect(item.actions.map((a) => a.id)).toEqual(['hand_on', 'decide']);
  });

  it('refuses a decision with no words, and leaves the card and the quiet chat as they were', async () => {
    const mine = await commitmentOf(complaintId);
    expect((await command('deskOperateDecide', mine.id, {})).status).toBe(400);
    expect((await command('deskOperateDecide', mine.id, { note: '   ' })).status).toBe(400);
    expect((await commitmentOf(complaintId)).state).not.toBe('closed');
    expect((await control()).control).toBe('human');
  });

  it('hands a card on to the founder: it leaves Ben’s list and stays in the record', async () => {
    const mine = await commitmentOf(escalationId);
    const response = await command('deskOperateHandOn', mine.id, { to: 'founder' });
    expect(response.status).toBe(200);
    expect(OperateAccepted.parse(await response.json()).outcome).toBe('handed_on');
    const after = await commitmentOf(escalationId);
    expect(after.accountableRole).toBe('owner');
    expect((await read()).items.map((i) => i.kind)).toEqual(['complaint']);
    expect(await eventsOf(escalationId)).toContain('exception.reassigned by party');
  });

  it('records a decision: the card and its commitment close, and the chat goes back to the desk', async () => {
    const mine = await commitmentOf(complaintId);
    const response = await command('deskOperateDecide', mine.id, { note: 'Rang them, visit rebooked.' });
    expect(response.status).toBe(200);
    expect(OperateAccepted.parse(await response.json()).outcome).toBe('decided');
    const closed = await commitmentOf(complaintId);
    expect(closed).toMatchObject({
      state: 'closed',
      closingEvidence: `card:${complaintId}:resolved:cleared`,
    });
    const view = await read();
    expect(view.items).toEqual([]);
    expect(view.closedToday).toBe(1);
    const chat = await control();
    expect(chat.control).toBe('desk');
    expect(await eventsOf(complaintId)).toContain('exception.resolved by party');
  });

  it('refuses a command on a card that is already closed', async () => {
    const mine = await commitmentOf(complaintId);
    expect((await command('deskOperateAccept', mine.id, {})).status).toBe(409);
  });

  it('refuses a card kind Operate does not decide yet', async () => {
    const mine = await commitmentOf(routineId);
    expect((await command('deskOperateDecide', mine.id, { note: 'done' })).status).toBe(400);
  });
});
