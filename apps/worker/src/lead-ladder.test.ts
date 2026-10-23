/**
 * The autonomy ladder holding the lead agent's sends, end to end over the embedded database
 * (PRD.md section 8 and requirement 27): the worker's lead agent replies at `auto`; the founder
 * demotes sending to "a person approves" on the ladder; the very next turn, in the same worker with
 * nothing restarted, the reply is not sent but held as an approval card in Ben's exceptions queue
 * with the words it would have sent. Ben approving it sends those words through the one gate in his
 * name and closes the card; declining the next one closes it and nothing goes.
 *
 * The models are scripted and the providers are fakes: no key is read and nothing is spent. Everyone
 * here is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { leadCaseOf, leadThreadOf, runLeadTool } from '@handy-os/agents';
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
  openException,
  readCommunicationRecovery,
  readDecisionLog,
  resolveCommunicationRecovery,
  stateConfigFor,
  putStateConfig,
  type OpenException,
} from '@handy-os/desk';
import { createFakePaymentProvider } from '@handy-os/money';
import { createFakeNotifier } from '@handy-os/orchestration/testing';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';
import type { LeadNudges, LeadNudgesInput } from './dbos/lead-nudges';
import { leadAgentFor, leadNudgeDue } from './lead-agent';
import { workingHoursDelayMs } from './dbos/lead-nudges';
import { deskFor, workDeskQueue, type DeskWorkerDeps } from './desk-worker';

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let secondBusiness: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  const seeded = await seedTestBusinesses(t.db);
  business = seeded.first;
  secondBusiness = seeded.second;
  providers = createFakeProviders();
});
afterAll(() => t.close());

let clock = new Date('2026-10-20T10:00:00Z').getTime();
const now = () => new Date(clock);
const later = (ms: number) => void (clock += ms);
const QUIET_MS = 8_000;
let PHONE = '+447700900871';

const QUESTIONS = [
  'Thanks. Is it a mixer tap with one lever?',
  'Thanks. Is the drip from the spout or from the base?',
  'Thanks. Can you see a model name on the tap?',
];

/** A scripted lead agent: each turn asks the next question, then closes. */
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
              { name: 'send_message', input: { text: QUESTIONS[turn++]!, template: null } },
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
  later(QUIET_MS);
}

const wired = () =>
  providers.messaging.sent.filter((m) => m.to === `whatsapp:${PHONE}` || m.to === PHONE).map((m) => m.body);

async function caseFileId(): Promise<string> {
  const [row] = await t.admin<{ id: string }>(
    `select cf.id from case_files cf
       join party_identifiers pi on pi.party_id = cf.party_id and pi.business_id = cf.business_id
      where pi.value = $1 order by cf.opened_at desc limit 1`,
    [PHONE],
  );
  if (!row) throw new Error(`no case for ${PHONE}`);
  return row.id;
}

/** The open approval card for the case's held send, and what Ben reads on it. */
async function approvalCard(fileId: string) {
  return withBusiness(t.db, business, async (scope) => {
    const stored = await loadCaseFile(scope, fileId);
    const item = stored!.file.held.find((h) => h.proposal)!;
    const card = (await listOpenExceptions(scope)).find(
      (row): row is OpenException<'held'> => row.kind === 'held' && row.context.recovery?.itemId === item.id,
    )!;
    return { item, card, view: await readCommunicationRecovery(scope, card) };
  });
}

describe('the autonomy ladder holds the lead agent’s sends', () => {
  it('holds sends from the next turn after a demotion, without a restart, for Ben to approve or decline', async () => {
    const ben = partyActor(business.parties.operator);
    // One worker for every turn: nothing is rebuilt or restarted between them.
    const schedules: LeadNudgesInput[] = [];
    const cancel = vi.fn(async () => {});
    const nudges: LeadNudges = {
      start: async (input) => {
        schedules.push(input);
        return {} as Awaited<ReturnType<LeadNudges['start']>>;
      },
      cancel,
      handle: () => {
        throw new Error('unused handle');
      },
    };
    const queue = createWorker({
      db: t.db,
      clock: now,
      handlers: queueHandlers({
        db: t.db,
        notifier: createFakeNotifier(),
        payments: createFakePaymentProvider(),
        leadNudges: () => nudges,
      }),
    });
    const deps: DeskWorkerDeps = {
      providers,
      now,
      desk: { client: scriptedLead() },
      leadAgent: true,
      leadNudges: nudges,
    };

    await writesIn('My kitchen tap drips all the time. NG9 2AB');
    const first = await workDeskQueue(t.db, business, deps);
    expect(first.turns[0]?.outcome).toMatchObject({ outcome: 'handled', result: { delivered: true } });
    expect(wired()).toEqual([QUESTIONS[0]]);

    // The founder moves sending one rung down: "a person approves".
    const moved = await withBusiness(t.db, business, (scope) =>
      demoteAction(scope, { action: 'send_message', segment: null, by: partyActor(business.parties.owner) }),
    );
    expect(moved).toEqual({ from: 'auto', to: 'approve' });
    expect(await withBusiness(t.db, business, (scope) => autonomyLevel(scope, 'send_message', null))).toBe(
      'approve',
    );

    await writesIn('It is a mixer tap with one lever.');
    const second = await workDeskQueue(t.db, business, deps);
    expect(second.turns[0]?.outcome).toMatchObject({ outcome: 'handled', result: { delivered: false } });
    expect(wired()).toEqual([QUESTIONS[0]]);

    const fileId = await caseFileId();
    const held = await approvalCard(fileId);
    expect(held.item.proposal).toMatchObject({ channel: 'whatsapp', body: QUESTIONS[1], template: null });
    expect(held.card.assignee).toBe('desk');
    expect(held.view).toMatchObject({ sendProposed: true, outgoingMessage: QUESTIONS[1] });
    const log = await withBusiness(t.db, business, (scope) => readDecisionLog(scope, fileId));
    expect(log.filter((d) => d.action === 'send_message').map((d) => d.autonomyLevel)).toEqual([
      'auto',
      'approve',
    ]);

    expect(schedules).toHaveLength(1);
    const approvedAt = now().toISOString();

    // Ben approves: the words go through the gate as written, in his name, and the card closes.
    const approved = await sendProposedReply(
      t.db,
      business,
      { row: held.card, by: ben, note: 'Good question, send it', at: now() },
      { providers, now },
    );
    expect(approved).toMatchObject({ outcome: 'sent' });
    if (!approved || approved.outcome !== 'sent') throw new Error('Expected the approval to send');
    expect(await queue.runDue()).toMatchObject({ done: 1, retried: 0, dead: 0 });
    const config = await withBusiness(t.db, business, (scope) => stateConfigFor(scope, 'chat_scoping'));
    expect(schedules[1]).toEqual({
      businessId: business.businessId,
      caseFileId: fileId,
      fromTurnId: approved.turnId,
      sentAt: approvedAt,
      nudges: config!.nudges,
    });
    expect(schedules).toHaveLength(2);
    expect(wired()).toEqual([QUESTIONS[0], QUESTIONS[1]]);
    await withBusiness(t.db, business, async (scope) => {
      expect(await openException(scope, held.card.key)).toBeNull();
      const stored = await loadCaseFile(scope, fileId);
      expect(stored!.file.held.some((h) => h.id === held.item.id)).toBe(false);
      const landed = stored!.file.turns.find(
        (turn) => approved?.outcome === 'sent' && turn.id === approved.turnId,
      );
      expect(landed).toMatchObject({ direction: 'outbound', body: QUESTIONS[1], approver: ben });
      expect(leadThreadOf(stored!.file).messages.at(-1)).toMatchObject({ from: 'agent', text: QUESTIONS[1] });
    });

    const approvedFile = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, fileId));
    const lead = leadAgentFor(t.db, business, now);
    const current = leadCaseOf(
      approvedFile!.file,
      approvedFile!.file.turns.at(-1)!,
      approvedFile!.file.parties[0]!,
      { now: now(), jobId: null },
    );
    expect(current.questionsAsked).toBe(2);
    const enriched = await lead.enrich!(approvedFile!.file, current);
    expect(enriched.repliesToday).toBe(2);
    const repeated = await runLeadTool(
      'send_message',
      { text: QUESTIONS[1], template: null },
      config!.tools,
      {
        leadCase: enriched,
        config: config!,
        ports: lead.ports(approvedFile!.file, enriched),
        state: { reply: null, slots: [], quotePence: [], quoteLink: null },
        effects: [],
        now: now(),
        dailyReplyCap: 8,
      },
    );
    expect(repeated.refused).toMatch(/asked already/);

    // The level still holds on the turn after: the next reply waits too, and Ben declines it.
    await writesIn('From the spout.');
    const third = await workDeskQueue(t.db, business, deps);
    expect(third.turns[0]?.outcome).toMatchObject({ outcome: 'handled', result: { delivered: false } });
    expect(cancel).toHaveBeenLastCalledWith(business.businessId, fileId, approved.turnId, 'reply');
    const next = await approvalCard(fileId);
    expect(next.item.proposal?.body).toBe(QUESTIONS[2]);
    expect(
      await withBusiness(t.db, business, (scope) =>
        resolveCommunicationRecovery(scope, {
          row: next.card,
          by: ben,
          note: 'I will ring them instead',
          at: now(),
          resolution: 'declined',
        }),
      ),
    ).toBe(true);
    expect(await queue.runDue()).toEqual({ done: 0, retried: 0, dead: 0 });
    expect(schedules).toHaveLength(2);
    expect(wired()).toEqual([QUESTIONS[0], QUESTIONS[1]]);
    await withBusiness(t.db, business, async (scope) => {
      expect(await openException(scope, next.card.key)).toBeNull();
      const stored = await loadCaseFile(scope, fileId);
      expect(stored!.file.held.some((h) => h.proposal)).toBe(false);
    });
  });

  it.each(['approved', 'declined'] as const)(
    'continues only the remaining nudges when the first hold is %s',
    async (resolution) => {
      business = secondBusiness;
      PHONE = resolution === 'approved' ? '+447700900872' : '+447700900873';
      clock = new Date('2026-10-20T10:00:00Z').getTime();
      const ben = partyActor(business.parties.operator);
      const state = await leadAgentFor(t.db, business, now).config('chat_scoping');
      await withBusiness(t.db, business, (scope) =>
        putStateConfig(
          scope,
          {
            ...state!,
            version: state!.version + 1,
            nudges: [
              { afterMinutes: 5, workingHoursOnly: true },
              { afterMinutes: 10, workingHoursOnly: true },
            ],
          },
          ben,
        ),
      );
      if ((await withBusiness(t.db, business, (scope) => autonomyLevel(scope, 'nudge', null))) === 'auto')
        await withBusiness(t.db, business, (scope) =>
          demoteAction(scope, {
            action: 'nudge',
            segment: null,
            by: partyActor(business.parties.owner),
          }),
        );
      let message = 0;
      const words = [
        'Is it a mixer tap?',
        'Just checking in about your tap.',
        'Let us know if you still need help.',
      ];
      const client = new FakeModelClient({
        router: (call) =>
          classifiedSource(call) !== null
            ? { communication: { kind: 'none', confidence: 1 } }
            : routerReading(),
        lead: ({ messages }) =>
          messages?.at(-1)?.role === 'tool_results'
            ? { final: { rationale: 'Reply prepared.', outcome: 'replied', declined: false } }
            : { tools: [{ name: 'send_message', input: { text: words[message++]!, template: null } }] },
      });
      const schedules: LeadNudgesInput[] = [];
      const nudges: LeadNudges = {
        start: async (input) => {
          schedules.push(input);
          return {} as Awaited<ReturnType<LeadNudges['start']>>;
        },
        cancel: async () => {},
        handle: () => {
          throw new Error('unused handle');
        },
      };
      const deps: DeskWorkerDeps = { providers, now, desk: { client }, leadAgent: true, leadNudges: nudges };
      const queue = createWorker({
        db: t.db,
        clock: now,
        handlers: queueHandlers({
          db: t.db,
          notifier: createFakeNotifier(),
          payments: createFakePaymentProvider(),
          leadNudges: () => nudges,
        }),
      });
      await writesIn('My kitchen tap drips. NG9 2AB');
      await workDeskQueue(t.db, business, deps);
      const fileId = await caseFileId();
      const original = schedules[0]!;
      expect(original.nudges).toHaveLength(2);
      const due = leadNudgeDue(t.db, business, () => deskFor(t.db, business, deps), now);
      later(workingHoursDelayMs(now(), original.nudges[0]!.afterMinutes));
      expect(await due({ ...original, nudge: 1, workingHoursOnly: true })).toBe('skipped');
      const held = await approvalCard(fileId);
      expect(held.item.proposal).toMatchObject({ nudge: 1, unansweredSince: original.fromTurnId });
      if (resolution === 'declined') {
        await withBusiness(t.db, business, (scope) =>
          resolveCommunicationRecovery(scope, {
            row: held.card,
            by: ben,
            at: now(),
            note: 'No more follow-ups',
            resolution,
          }),
        );
        expect(await queue.runDue()).toEqual({ done: 0, retried: 0, dead: 0 });
        expect(schedules).toHaveLength(1);
        expect(wired()).toEqual([words[0]]);
        return;
      }
      const approved = await sendProposedReply(
        t.db,
        business,
        {
          row: held.card,
          by: ben,
          at: now(),
          note: 'Send the nudge',
        },
        { providers, now },
      );
      if (approved?.outcome !== 'sent') throw new Error('the first nudge was not sent');
      const sentAt = now().toISOString();
      expect(await queue.runDue()).toEqual({ done: 1, retried: 0, dead: 0 });
      expect(schedules[1]).toEqual({ ...original, fromTurnId: approved.turnId, sentAt, afterNudge: 1 });
      later(workingHoursDelayMs(now(), original.nudges[1]!.afterMinutes));
      expect(await due({ ...schedules[1]!, nudge: 2, workingHoursOnly: true })).toBe('skipped');
      const second = await approvalCard(fileId);
      expect(second.item.proposal).toMatchObject({
        nudge: 2,
        unansweredSince: approved.turnId,
        body: words[2],
      });
      expect(
        await sendProposedReply(
          t.db,
          business,
          {
            row: second.card,
            by: ben,
            at: now(),
            note: 'Send the second nudge',
          },
          { providers, now },
        ),
      ).toMatchObject({ outcome: 'sent' });
      expect(await queue.runDue()).toEqual({ done: 1, retried: 0, dead: 0 });
      expect(schedules).toHaveLength(2);
      expect(wired()).toEqual(words);
    },
  );
});
