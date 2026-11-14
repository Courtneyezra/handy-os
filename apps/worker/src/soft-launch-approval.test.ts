/**
 * Approval mode for a soft launch, end to end through the worker's desk queue over the embedded
 * database (docs/soft-launch-checklist.md, "Approval mode"): before the first lead, the founder holds
 * the lead agent's replies business-wide on the autonomy ladder. From then on a customer's message
 * produces a drafted reply on Ben's queue and nothing reaches the customer. Ben approving it sends
 * exactly those words, once, through the one gate in his name; approving with his own changes sends
 * his words instead; declining sends nothing. Lifting the hold lets the next reply go on its own.
 *
 * The models are scripted and the providers are fakes: no key is read and nothing is spent. Everyone
 * here is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { classifiedSource, FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { receiveMessage, sendProposedReply } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { partyActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  autonomyLevel,
  demoteAction,
  listOpenExceptions,
  loadCaseFile,
  promoteAction,
  readCommunicationRecovery,
  readLadder,
  resolveCommunicationRecovery,
  type OpenException,
} from '@handy-os/desk';
import type { LeadNudges } from './dbos/lead-nudges';
import { workDeskQueue, type DeskWorkerDeps } from './desk-worker';

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
});
afterAll(() => t.close());

let clock = new Date('2026-11-16T10:00:00Z').getTime();
const now = () => new Date(clock);
const PHONE = '+447700900881';

const DRAFTS = [
  'Thanks. Is it a mixer tap with one lever?',
  'Thanks. Is the drip from the spout or from the base, and can you see a model name on it?',
  'Thanks. Can you send a photo of the tap?',
  'Thanks. Is the tap in the kitchen or the bathroom?',
];

/** The actions that put the lead agent's own words in front of a customer. */
const HELD = ['send_message', 'nudge', 'offer_call', 'business_facts'] as const;

function scriptedLead() {
  let turn = 0;
  return new FakeModelClient({
    router: (call) =>
      classifiedSource(call) !== null ? { communication: { kind: 'none', confidence: 1 } } : routerReading(),
    lead: ({ messages }) =>
      messages?.at(-1)?.role === 'tool_results'
        ? { final: { rationale: 'Asked the one open question.', outcome: 'replied', declined: false } }
        : {
            tools: [
              {
                name: 'update_brief',
                input: {
                  category: 'tap_replacement',
                  fields: [
                    { key: 'job_type', value: 'repair kitchen tap', confidence: 0.9, evidence_message: 1 },
                  ],
                },
              },
              { name: 'send_message', input: { text: DRAFTS[turn++]!, template: null } },
            ],
          },
  });
}

async function writesIn(body: string) {
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${PHONE}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  clock += 8_000;
}

/** Everything the providers carried to the customer, on any channel. */
const reachedCustomer = () =>
  providers.messaging.sent.filter((m) => m.to === `whatsapp:${PHONE}` || m.to === PHONE).map((m) => m.body);

/** The one reply waiting for Ben on his queue, as his card reads it. */
async function waitingForBen() {
  return withBusiness(t.db, business, async (scope) => {
    const cards = (await listOpenExceptions(scope)).filter(
      (row): row is OpenException<'held'> => row.kind === 'held' && !!row.context.recovery?.itemId,
    );
    const drafts = [];
    for (const card of cards) {
      const view = await readCommunicationRecovery(scope, card);
      if (view?.sendProposed) drafts.push({ card, view });
    }
    expect(drafts).toHaveLength(1);
    return drafts[0]!;
  });
}

const noDraftWaiting = async () =>
  withBusiness(t.db, business, async (scope) => {
    for (const row of await listOpenExceptions(scope))
      if (row.kind === 'held' && (await readCommunicationRecovery(scope, row))?.sendProposed) return false;
    return true;
  });

it('holds every reply for Ben from the first lead: approve, edit, decline, then lift the hold', async () => {
  const founder = partyActor(business.parties.owner);
  const ben = partyActor(business.parties.operator);
  const nudges: LeadNudges = {
    start: async () => ({}) as Awaited<ReturnType<LeadNudges['start']>>,
    cancel: async () => {},
    handle: () => {
      throw new Error('unused handle');
    },
  };
  const deps: DeskWorkerDeps = {
    providers,
    now,
    desk: { client: scriptedLead() },
    leadAgent: true,
    leadNudges: nudges,
  };

  // Before any lead: the founder holds the agent's words business-wide, as the Autonomy screen does.
  await withBusiness(t.db, business, async (scope) => {
    for (const action of HELD) {
      expect(await demoteAction(scope, { action, segment: null, by: founder })).toEqual({
        from: 'auto',
        to: 'approve',
      });
      expect(await autonomyLevel(scope, action, null)).toBe('approve');
    }
    const rungs = await readLadder(scope);
    for (const action of HELD)
      expect(rungs.find((r) => r.action === action && r.segment === null)).toMatchObject({
        level: 'approve',
        canPromote: true,
      });
  });

  // 1. The first message: a draft for Ben, and nothing at all to the customer.
  await writesIn('My kitchen tap drips all the time. NG9 2AB');
  const first = await workDeskQueue(t.db, business, deps);
  expect(first.turns[0]?.outcome).toMatchObject({ outcome: 'handled', result: { delivered: false } });
  expect(reachedCustomer()).toEqual([]);
  const draft = await waitingForBen();
  expect(draft.card.assignee).toBe('desk');
  expect(draft.view.outgoingMessage).toBe(DRAFTS[0]);

  // Ben approves: exactly those words go, once, in his name. Approving again sends nothing more.
  const approval = { row: draft.card, by: ben, note: 'Approved as written', at: now() };
  expect(await sendProposedReply(t.db, business, approval, { providers, now })).toMatchObject({
    outcome: 'sent',
  });
  expect(reachedCustomer()).toEqual([DRAFTS[0]]);
  expect(await sendProposedReply(t.db, business, approval, { providers, now })).toMatchObject({
    outcome: 'not_sent',
  });
  expect(reachedCustomer()).toEqual([DRAFTS[0]]);
  expect(await noDraftWaiting()).toBe(true);
  const fileId = draft.card.context.recovery!.caseFileId!;
  const afterApproval = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, fileId));
  expect(afterApproval!.file.turns.at(-1)).toMatchObject({
    direction: 'outbound',
    body: DRAFTS[0],
    approver: ben,
  });

  // 2. Ben changes the words: his wording goes, the agent's never does.
  await writesIn('It is a mixer tap with one lever.');
  await workDeskQueue(t.db, business, deps);
  expect(reachedCustomer()).toEqual([DRAFTS[0]]);
  const second = await waitingForBen();
  expect(second.view.outgoingMessage).toBe(DRAFTS[1]);
  const edited = 'Thanks. Is the drip from the spout or from the base?';
  expect(
    await sendProposedReply(
      t.db,
      business,
      { row: second.card, by: ben, note: 'Approved with changes', at: now(), editedBody: edited },
      { providers, now },
    ),
  ).toMatchObject({ outcome: 'sent' });
  expect(reachedCustomer()).toEqual([DRAFTS[0], edited]);
  const afterEdit = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, fileId));
  expect(afterEdit!.file.turns.at(-1)).toMatchObject({ direction: 'outbound', body: edited, approver: ben });

  // 3. Ben declines: the card closes and nothing goes.
  await writesIn('From the spout.');
  await workDeskQueue(t.db, business, deps);
  const third = await waitingForBen();
  expect(third.view.outgoingMessage).toBe(DRAFTS[2]);
  expect(
    await withBusiness(t.db, business, (scope) =>
      resolveCommunicationRecovery(scope, {
        row: third.card,
        by: ben,
        note: 'I will ring them instead',
        at: now(),
        resolution: 'declined',
      }),
    ),
  ).toBe(true);
  expect(reachedCustomer()).toEqual([DRAFTS[0], edited]);
  expect(await noDraftWaiting()).toBe(true);

  // 4. Trust built: the founder lifts the hold, and the next reply goes without Ben.
  await withBusiness(t.db, business, async (scope) => {
    for (const action of HELD)
      expect(await promoteAction(scope, { action, segment: null, by: founder })).toEqual({
        from: 'approve',
        to: 'auto',
      });
  });
  await writesIn('It is in the kitchen, by the way.');
  const fourth = await workDeskQueue(t.db, business, deps);
  expect(fourth.turns[0]?.outcome).toMatchObject({ outcome: 'handled', result: { delivered: true } });
  expect(reachedCustomer()).toEqual([DRAFTS[0], edited, DRAFTS[3]]);
  expect(await noDraftWaiting()).toBe(true);
});
