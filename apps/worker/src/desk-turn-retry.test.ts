/**
 * The captain's bench conversation of 23 Oct 2026, as the worker runs it. The customer said "no
 * thats all for now", the lead agent moved the case to ready and staged its reply, and the quote
 * agent's high-impact question named a line, "Fit three internal doors", where a brief field
 * belongs. That key reached the decision log as free text, the desk's turn threw before its reply
 * went, and the queue replayed the whole turn: each attempt called every model again and left its
 * projections and its decisions behind, and the quote it drafted belonged to no conversation.
 *
 * Here the quoter's question reopens the gate under a slug and is asked once; a turn that fails
 * once and then succeeds leaves one set of everything, and its retry calls no quoting model again.
 *
 * The models are scripted and the providers are fakes: no key is read and nothing is spent. The
 * customer is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  COMMUNICATION_SYSTEM,
  QUOTE_AGENT_SYSTEM,
  type AgentMessage,
  type LeadDeskDeps,
  type QuoteAgentOutput,
} from '@handy-os/agents';
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadCaseFile } from '@handy-os/desk';
import { setQuotingSetting } from '@handy-os/quoting';
import { systemActor } from '@handy-os/contracts';
import { workDeskQueue, type DeskWorkerDeps } from './desk-worker';
import { RETRY_BASE_MS } from './desk-queue';
import { leadAgentFor } from './lead-agent';

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders('retry-');
  await withBusiness(t.db, business, (scope) =>
    setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', systemActor('test')),
  );
}, 120_000);
afterAll(() => t.close());

let clock = new Date('2026-10-23T09:00:00Z').getTime();
const now = () => new Date(clock);
const QUIET_MS = 8_000;

let serial = 703;
const mobile = () => `+447700900${serial++}`;

const REOPENED_CASE = "The quoter's questions reopened the gate";
const PROMISE =
  "Lovely, thanks for confirming.\n\nWe'll get it priced up from what you've told us and send the quote over.";
const QUESTION = 'Are the doors pre-hung, or do they need hanging and trimming?';

/** The quote agent's draft for the doors: its high-impact question names a line, not a field. */
const DOORS_DRAFT: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Fit three customer-supplied internal doors',
      hours: 4.5,
      materials: [],
      confidence: 0.5,
      category: 'general_fixing',
      not_included: ['Supplying doors or ironmongery'],
      assumptions: ['Customer supplies all three doors'],
    },
  ],
  open_questions: [{ question: QUESTION, impact: 'high', field: 'Fit three internal doors' }],
  no_catalogue_match: [],
  explanation: 'We will hang the three internal doors you have bought.',
};

/** The lead agent: on the scoped case it moves to ready and says the quote follows; on the reopened one it asks. */
function lead(messages: AgentMessage[]) {
  const last = messages.at(-1);
  if (last?.role === 'tool_results')
    return { final: { rationale: 'Scoped the doors.', outcome: 'replied', declined: false } };
  const opening = messages[0]?.role === 'user' ? messages[0].text : '';
  const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
  if (opening.includes(REOPENED_CASE)) return { tools: [send(QUESTION)] };
  return {
    tools: [
      {
        name: 'update_brief',
        input: {
          category: 'odd_jobs',
          fields: [
            { key: 'job_type', value: 'fit internal doors', confidence: 0.95, evidence_message: 1 },
            { key: 'customer_supplies_materials', value: true, confidence: 0.95, evidence_message: 1 },
            // Each listed job's own fields (gate taxonomy v5): the doors are internal, in their frames.
            { key: 'door_type__1', value: 'internal', confidence: 0.95, evidence_message: 1 },
            { key: 'existing_frames__1', value: true, confidence: 0.95, evidence_message: 1 },
            { key: 'postcode', value: 'NG7 4DU', confidence: 0.97, evidence_message: 1 },
          ],
        },
      },
      { name: 'transition', input: { to_stage: 'ready' } },
      send(PROMISE),
    ],
  };
}

function benchClient() {
  return new FakeModelClient({
    router: (call) =>
      call.system === COMMUNICATION_SYSTEM
        ? { communication: { kind: 'none', confidence: 1 } }
        : routerReading(),
    specialist: (call) => {
      if (call.system.startsWith(QUOTE_AGENT_SYSTEM)) return DOORS_DRAFT;
      if (call.user.startsWith('Choose the job category')) return { category: 'odd_jobs' };
      // The intake's reading of the work the customer described, before the quote agent drafts.
      if (call.user.startsWith('Customer:'))
        return {
          lines: [
            {
              title: 'Fit three internal doors',
              category: 'general_fixing',
              qty: 3,
              detail: 'Customer supplies the doors.',
              assumptions: [],
              notIncluded: [],
            },
          ],
          missing: [],
        };
      // The brief's extraction pass beside the loop: it fails and is skipped.
      return { error: 'not scripted' };
    },
    lead: ({ messages }) => lead(messages ?? []),
  });
}

async function writesIn(from: string, body: string) {
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${from}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
}

/** What the turn left on the record, for the conversation with this number. */
async function recordOf(phone: string) {
  const [file] = await t.admin<{ id: string; job_id: string; objective_id: string }>(
    `select cf.id, cf.job_id, j.objective_id from case_files cf
       join party_identifiers pi on pi.party_id = cf.party_id and pi.business_id = cf.business_id
       join jobs j on j.business_id = cf.business_id and j.id = cf.job_id
      where pi.value = $1 order by cf.opened_at desc limit 1`,
    [phone],
  );
  if (!file) throw new Error(`no case for ${phone}`);
  const versions = await t.admin<{ quote_id: string; version_no: number }>(
    `select q.id as quote_id, v.version_no from quote_versions v
       join quotes q on q.business_id = v.business_id and q.id = v.quote_id
      where q.business_id = $1 and q.job_id = $2`,
    [business.businessId, file.job_id],
  );
  const projections = await t.admin<{ type: string; key: string }>(
    `select type, idempotency_key as key from events
      where business_id = $1 and type in ('objective.enquiry_projected', 'job.enquiry_projected')
        and subject_id in ($2, $3)`,
    [business.businessId, file.job_id, file.objective_id],
  );
  const decisions = await t.admin<{ action: string; run_id: string }>(
    `select payload->>'action' as action, run_id from events
      where business_id = $1 and type = 'agent.decided' and subject_id = $2
        and payload->>'agent' in ('lead', 'quote') order by seq`,
    [business.businessId, file.id],
  );
  const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, file.id));
  return { file: stored!.file, versions, projections, decisions };
}

const sentTo = (phone: string) =>
  providers.messaging.sent.filter((m) => m.to === phone || m.to === `whatsapp:${phone}`);

describe('the bench conversation on the worker', () => {
  it.each([
    ['runs once', 'none'],
    ['fails once writing its log, then succeeds', 'log'],
    ['fails after sending before the case is saved, then succeeds', 'sent'],
    ['fails after flushing before sending, then succeeds', 'flushed'],
  ])(
    "reopens the gate on the quoter's free-text field and %s with one set of side effects",
    async (_name, failure) => {
      const phone = mobile();
      const client = benchClient();
      const real = leadAgentFor(t.db, business, now);
      let failed = false;
      const deps: DeskWorkerDeps = {
        providers,
        now,
        leadAgent: true,
        desk: {
          client,
          lead: {
            ...real,
            enrich: async (file, leadCase) => {
              if (failure === 'sent' && !failed && sentTo(phone).length) {
                failed = true;
                throw new Error('the connection was reset after sending');
              }
              return real.enrich!(file, leadCase);
            },
            // A transient failure writing the turn's log, after the draft was stored and before the reply.
            recordTurn: async (...args: Parameters<NonNullable<LeadDeskDeps['recordTurn']>>) => {
              if (failure === 'log' && !failed) {
                failed = true;
                throw new Error('the connection was reset');
              }
              if (failed && (failure === 'sent' || failure === 'flushed')) {
                const entry = args[2].find((entry) => entry.kind === 'decisions');
                if (entry?.kind === 'decisions') entry.decisions.push({ ...entry.decisions[0]!, step: 999 });
              }
              await real.recordTurn!(...args);
              if (failure === 'flushed' && !failed) {
                failed = true;
                throw new Error('the connection was reset after flushing');
              }
            },
          },
        },
      };
      await writesIn(
        phone,
        'I have three internal doors to fit in the existing frames, and I have the doors. NG7 4DU. no thats all for now',
      );
      clock += QUIET_MS;
      const first = await workDeskQueue(t.db, business, deps);
      const quoting = () => client.calls.filter((c) => c.system.startsWith(QUOTE_AGENT_SYSTEM)).length;
      const intake = () => client.calls.filter((c) => c.user.startsWith('Customer:')).length;
      if (failure !== 'none') {
        expect(first.turns[0]?.outcome).toEqual({ outcome: 'failed', gaveUp: false });
        expect(sentTo(phone)).toHaveLength(failure === 'sent' ? 1 : 0);
        const before = failure === 'sent' || failure === 'flushed' ? await recordOf(phone) : null;
        const leadCalls = () => client.calls.filter((call) => call.role === 'lead').length;
        const callsBefore = leadCalls();
        expect(quoting()).toBe(1);
        clock += RETRY_BASE_MS;
        const retried = await workDeskQueue(t.db, business, deps);
        expect(retried.turns[0]?.outcome).toMatchObject({ outcome: 'handled' });
        if (before) {
          expect((await recordOf(phone)).decisions).toEqual(before.decisions);
          expect(leadCalls()).toBeGreaterThan(callsBefore);
          expect((await workDeskQueue(t.db, business, deps)).turns).toEqual([]);
        }
      } else expect(first.turns[0]?.outcome).toMatchObject({ outcome: 'handled' });

      // The retry read back the draft the failed attempt stored: no quoting model was called again.
      expect(quoting()).toBe(1);
      expect(intake()).toBe(1);
      // One reply: the quoter's question, not the promise the first pass staged.
      expect(sentTo(phone).map((m) => m.body)).toEqual([QUESTION]);

      const { file, versions, projections, decisions } = await recordOf(phone);
      // One draft, and the conversation holds it: it waits for the customer's answer.
      expect(versions).toHaveLength(1);
      expect(file.job.quoteRef).toBe(versions[0]!.quote_id);
      expect(file.stage).toBe('scoping');
      expect(file.gateReopen?.fields.map((f) => f.key)).toEqual(['fit_three_internal_doors']);
      expect(file.facts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'job_type', value: 'fit internal doors' }),
          expect.objectContaining({ key: 'customer_supplies_materials', value: 'true' }),
          expect.objectContaining({ key: 'location', value: 'NG7 4DU' }),
        ]),
      );
      expect(
        file.held.some(
          (item) =>
            item.reason.includes('the lead agent’s reply was not sent') ||
            item.reason.includes("the lead agent's reply was not sent"),
        ),
      ).toBe(false);
      const outbound = file.turns.find((turn) => turn.direction === 'outbound' && turn.body === QUESTION);
      expect(outbound).toBeDefined();
      // Each projection once, under keys that never collide.
      expect(projections.map((p) => p.type).sort()).toEqual([
        'job.enquiry_projected',
        'objective.enquiry_projected',
      ]);
      // One set of decisions, all from the attempt that sent.
      expect(decisions.filter((d) => d.action.startsWith('gate.')).map((d) => d.action)).toEqual([
        'gate.pass',
        'gate.reopen',
      ]);
      expect(decisions.filter((d) => d.action === 'turn.replied')).toHaveLength(2);
      expect(new Set(decisions.map((d) => d.run_id)).size).toBe(1);
    },
    120_000,
  );
});
