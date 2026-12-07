/**
 * The owner's approved plan: Ben is brought in for a short list of matters, and the open cards that
 * list would not raise close into his Activity. Over the embedded test Postgres.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { receiveMessage } from '@handy-os/comms';
import { STRICT_HANDOFFS_ACTOR, systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { appendTurn, holdItem } from './case-file';
import { createCaseFile, loadCaseFile, openEnquiryJob, saveCaseFile } from './database-store';
import { listOpenExceptions, raiseCommunicationRecovery, raiseEscalation } from './exceptions';
import { MISSING_FOR, type HeldKind } from './hold-reasons';
import type * as ModelRetry from './model-retry';
import { LEAD_TURN_FAILED_HOLD } from './model-retry';
import { closeUnraisedHandoffs } from './strict-handoffs';
import { openConversation } from './testing';

const TEST = systemActor('test');

/** On while a test seeds a file as the desk before this rule saved it: a save then releases nothing. */
const earlier = vi.hoisted(() => ({ desk: false }));
vi.mock('./model-retry', async (original) => {
  const actual = await original<typeof ModelRetry>();
  return {
    ...actual,
    releaseOvertakenFailures: (...args: Parameters<typeof actual.releaseOvertakenFailures>) => {
      if (!earlier.desk) actual.releaseOvertakenFailures(...args);
    },
  };
});

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const inBusiness = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

/** A kept conversation holding one item for each of `holds`, with or without a reply sent since. */
async function keptWith(
  holds: { kind: HeldKind; reason: string }[],
  answered: boolean,
  /** A second message that has had a reply, written after the held one. */
  thenAnswered?: string,
) {
  const partyId = seeded.first.parties.admin;
  const { file } = openConversation(
    { personId: partyId, text: 'Can I pay for the shelves in two halves?' },
    {
      newId: (prefix) =>
        prefix === 'case' || prefix === 'turn' ? randomUUID() : `${prefix}_${randomUUID()}`,
    },
  );
  return inBusiness(async (scope) => {
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: partyId, by: TEST });
    const stored = await createCaseFile(scope, {
      file,
      conversationId: seeded.first.conversationId,
      partyId,
      jobId,
      by: TEST,
    });
    const first = stored.file.turns[0]!;
    const ids = holds.map(({ kind, reason }) => {
      const held = holdItem(stored.file, {
        approver: { kind: 'human', id: 'ben' },
        asked: first.body,
        reason,
        missing: MISSING_FOR[kind],
        turnId: first.id,
      });
      if (!held.ok) throw new Error(held.reason);
      return held.value.id;
    });
    if (answered) {
      const reply = appendTurn(stored.file, {
        id: randomUUID(),
        at: first.at,
        partyId,
        channel: first.channel,
        direction: 'outbound',
        kind: 'text',
        media: [],
        body: 'We do not have that detail to hand.',
        runId: `run_${randomUUID()}`,
        approver: 'ben',
        answers: [first.id],
      });
      if (!reply.ok) throw new Error(reply.reason);
    }
    if (thenAnswered) {
      const next = appendTurn(stored.file, {
        id: randomUUID(),
        at: new Date(Date.parse(first.at) + 60_000).toISOString(),
        partyId,
        channel: first.channel,
        direction: 'inbound',
        kind: 'text',
        media: [],
        body: thenAnswered,
        runId: null,
        approver: null,
      });
      if (!next.ok) throw new Error(next.reason);
      const reply = appendTurn(stored.file, {
        id: randomUUID(),
        at: new Date(Date.parse(first.at) + 120_000).toISOString(),
        partyId,
        channel: first.channel,
        direction: 'outbound',
        kind: 'text',
        media: [],
        body: 'Yes, we can look at that as well.',
        runId: `run_${randomUUID()}`,
        approver: 'ben',
        answers: [next.value.id],
      });
      if (!reply.ok) throw new Error(reply.reason);
    }
    await saveCaseFile(scope, stored, { by: TEST });
    return { caseFileId: stored.file.id, ids };
  });
}

const cardedItems = async () =>
  (await inBusiness(listOpenExceptions)).flatMap((card) => {
    const context = card.context as { itemId?: string; recovery?: { itemId?: string } };
    const id = context.recovery?.itemId ?? context.itemId;
    return id ? [id] : [];
  });

const heldIn = async (caseFileId: string) =>
  (await inBusiness((scope) => loadCaseFile(scope, caseFileId)))!.file.held.map((item) => item.id);

it('closes the answered cards the rule would not raise, once, and keeps the rest for Ben', async () => {
  const answered = await keptWith(
    [
      { kind: 'lead_flag', reason: 'lead_flag: asked about parking' },
      { kind: 'lead_escalation', reason: 'to ben, pricing: wants to pay in two halves' },
      { kind: 'lead_escalation', reason: 'to ben, refund: wants the deposit back' },
    ],
    true,
  );
  const waiting = await keptWith([{ kind: 'lead_flag', reason: 'lead_flag: asked about a skip' }], false);
  const [flag, pricing, refund] = answered.ids;
  const unanswered = waiting.ids[0]!;
  expect(await cardedItems()).toEqual(expect.arrayContaining([flag, pricing, refund, unanswered]));

  expect(await closeUnraisedHandoffs(t.db, seeded.first, new Date())).toBe(2);

  expect(await heldIn(answered.caseFileId)).toEqual([refund]);
  expect(await heldIn(waiting.caseFileId)).toEqual([unanswered]);
  const open = await cardedItems();
  expect(open).toEqual(expect.arrayContaining([refund, unanswered]));
  expect(open).not.toContain(flag);
  expect(open).not.toContain(pricing);
  // Activity lists a card closed this way by who closed it.
  expect(
    await t.admin(
      "select count(*)::int as n from events where business_id=$1 and type='exception.resolved' and actor=$2",
      [seeded.first.businessId, STRICT_HANDOFFS_ACTOR],
    ),
  ).toEqual([{ n: 2 }]);
  expect(await closeUnraisedHandoffs(t.db, seeded.first, new Date())).toBe(0);
});

it('closes the answered safety and urgent router cards, and keeps one that also names a legal threat', async () => {
  const { caseFileId, ids } = await keptWith(
    [
      { kind: 'router_escalation', reason: 'router_escalation: safety' },
      { kind: 'router_escalation', reason: 'router_escalation: urgent' },
      { kind: 'router_escalation', reason: 'router_escalation: urgent, legal' },
    ],
    true,
  );
  const [safety, urgent, legal] = ids;
  expect(await cardedItems()).toEqual(expect.arrayContaining(ids));

  await closeUnraisedHandoffs(t.db, seeded.first, new Date());

  expect(await heldIn(caseFileId)).toEqual([legal]);
  const open = await cardedItems();
  expect(open).toContain(legal);
  expect(open).not.toContain(safety);
  expect(open).not.toContain(urgent);
});

it('keeps the answered complaint, legal, abuse, child and identity cards for Ben', async () => {
  const { caseFileId, ids } = await keptWith(
    [
      { kind: 'lead_escalation', reason: 'to ben, complaint: says the shelf has come down' },
      { kind: 'lead_escalation', reason: 'to ben, legal: says a solicitor will be in touch' },
      { kind: 'lead_escalation', reason: 'to ben, abuse: swears at the desk' },
      { kind: 'lead_escalation', reason: 'to ben, minor: says they are thirteen' },
      { kind: 'lead_escalation', reason: 'to ben, identity: may not be the tenant' },
    ],
    true,
  );

  await closeUnraisedHandoffs(t.db, seeded.first, new Date());

  expect(await heldIn(caseFileId)).toEqual(ids);
  expect(await cardedItems()).toEqual(expect.arrayContaining(ids));
});

it('closes a failed turn a later reply passed, and keeps one nothing has answered', async () => {
  const failed = {
    kind: 'lead_turn_failed' as const,
    reason: `${LEAD_TURN_FAILED_HOLD}with status 400`,
  };
  earlier.desk = true;
  const passed = await keptWith([failed], false, 'Could you look at the back gate too?');
  const stuck = await keptWith([failed], false);
  earlier.desk = false;
  expect(await cardedItems()).toEqual(expect.arrayContaining([...passed.ids, ...stuck.ids]));

  await closeUnraisedHandoffs(t.db, seeded.first, new Date());

  expect(await heldIn(passed.caseFileId)).toEqual([]);
  expect(await heldIn(stuck.caseFileId)).toEqual(stuck.ids);
  const open = await cardedItems();
  expect(open).toEqual(expect.arrayContaining(stuck.ids));
  expect(open).not.toContain(passed.ids[0]);
});

/** A message from the seeded customer, whose thread has one reply, sent as the seed was written. */
async function customerWrote(body: string, at: Date) {
  const arrived = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: `whatsapp:${seeded.first.customerPhone}`,
      to: `whatsapp:${seeded.first.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => at },
  );
  if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
  return { turnId: arrived.turnId, conversationId: arrived.conversationId };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const beforeTheReply = () => new Date(Date.now() - DAY_MS);
const afterTheReply = () => new Date(Date.now() + DAY_MS);

const openIds = async () => (await inBusiness(listOpenExceptions)).map((card) => card.id);

it('closes an emergency card that holds nothing once the customer has had a reply', async () => {
  const card = async (body: string, escalations: ('safety' | 'urgent' | 'legal')[], at: Date) => {
    const { turnId, conversationId } = await customerWrote(body, at);
    return inBusiness(async (scope) => {
      return (
        await raiseEscalation(scope, {
          subjectId: turnId,
          escalations,
          turnId,
          conversationId,
          jobId: null,
          by: TEST,
        })
      ).id;
    });
  };
  const gas = await card('I can smell gas by the cooker', ['safety'], beforeTheReply());
  const sued = await card(
    'The pipe burst and my solicitor will write',
    ['urgent', 'legal'],
    beforeTheReply(),
  );
  const waiting = await card('Water is coming through the ceiling', ['urgent'], afterTheReply());

  await closeUnraisedHandoffs(t.db, seeded.first, new Date());

  const open = await openIds();
  expect(open).not.toContain(gas);
  expect(open).toEqual(expect.arrayContaining([sued, waiting]));
});

it('closes the card of a sure stop, and keeps an unsure one and a request to delete their data', async () => {
  const card = async (body: string, requiresConfirmation: boolean) => {
    const { turnId, conversationId } = await customerWrote(body, beforeTheReply());
    return inBusiness(async (scope) => {
      return (
        await raiseCommunicationRecovery(scope, {
          sourceId: turnId,
          failureKind: 'unresolved_hold',
          turnId,
          conversationId,
          jobId: null,
          communicationReview: {
            requiresConfirmation,
            sourceTurnIds: [turnId],
            proposedKind: 'all_contact',
            confidence: requiresConfirmation ? 0.4 : 0.98,
            threshold: 0.8,
            previousControl: 'desk',
            previousRevision: 'rev-1',
          },
          by: TEST,
        })
      ).id;
    });
  };
  const sure = await card('Please stop messaging me', false);
  const unsure = await card('Maybe leave it with the messages', true);
  const erasure = await card('Stop messaging me and delete all my data', false);

  await closeUnraisedHandoffs(t.db, seeded.first, new Date());

  const open = await openIds();
  expect(open).not.toContain(sure);
  expect(open).toEqual(expect.arrayContaining([unsure, erasure]));
});
