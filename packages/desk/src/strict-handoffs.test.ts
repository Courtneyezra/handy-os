/**
 * The owner's approved plan: Ben is brought in for a short list of matters, and the open cards that
 * list would not raise close into his Activity. Over the embedded test Postgres.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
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
import { listOpenExceptions } from './exceptions';
import { MISSING_FOR } from './hold-reasons';
import { closeUnraisedHandoffs } from './strict-handoffs';
import { openConversation } from './testing';

const TEST = systemActor('test');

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
  holds: { kind: 'lead_flag' | 'lead_escalation'; reason: string }[],
  answered: boolean,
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
