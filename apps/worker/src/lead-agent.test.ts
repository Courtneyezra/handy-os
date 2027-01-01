import { addTestHandyman, addTestJob, TEST_CENTRE } from '@handy-os/orchestration/testing';
/**
 * The lead agent as the worker runs it, end to end over the embedded database: a lead arrives
 * through the channel layer, the worker's desk hands the turn to the lead agent, its state config is
 * read from the synced `state_config` table, its reply leaves through the one outbound gate, and its
 * decisions are on the decision log. A person who takes the thread mutes it: no model is called and
 * nothing is sent until they release it (PRD.md section 7, non-negotiable 7).
 *
 * The models are scripted and the providers are fakes: no key is read and nothing is spent. Everyone
 * here is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  leadCaseOf,
  loadStateConfigFile,
  runLeadTool,
  stateConfigMap,
  type LeadToolContext,
  type LeadCase,
} from '@handy-os/agents';
import { COMMUNICATION_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, callRepliesRead, routerReading } from '@handy-os/agents/testing';
import { eraseParty } from '@handy-os/compliance';
import { addHome, addLandlord, partyForTypedPhone, recordOptOut } from '@handy-os/identity';
import {
  conversationOf,
  receiveEmail,
  receiveMessage,
  leadOwnsQuote,
  ringWaitingCall,
} from '@handy-os/comms';
import {
  createFakeProviders,
  createFakeVoiceProvider,
  setTestSetting,
  type FakeProviders,
} from '@handy-os/comms/testing';
import {
  areaSummaryWords,
  autonomySettingKey,
  DEFAULT_SERVICE_AREAS,
  GATE_TAXONOMY,
  KNOWLEDGE_BASE_SEED,
  partyActor,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import {
  approveOrEditQuote,
  deliverApprovedQuote,
  loadQuoteForJob,
  loadQuoteVersion,
  recordQuoteOpened,
  reissueQuote,
} from '@handy-os/quoting';
import { priceTestJob } from '@handy-os/quoting/testing';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  setServiceAreas,
  approveKnowledgeEntry,
  listKnowledgeBase,
  markKnowledgeFactChecked,
  loadCaseFile,
  holdItem,
  noteOnItem,
  saveCaseFile,
  createCaseFile,
  openCaseFilesOf,
  openEnquiryJob,
  loadStateConfig,
  readDecisionLog,
  releaseThread,
  takeThread,
} from '@handy-os/desk';
import { setStandingDay, setTypedDay, addDays, ukDay } from '@handy-os/scheduling';
import {
  assignLead,
  recordHomeIssue,
  releaseLead,
  setAllocationSetting,
  vetHandyman,
} from '@handy-os/orchestration';
import { deskFor, workDeskQueue, type DeskWorkerDeps } from './desk-worker';
import type { LeadNudges, LeadNudgesInput } from './dbos/lead-nudges';
import { leadAgentFor, leadNudgeDue } from './lead-agent';

let t: TestDatabase;
let business: SeededBusiness;
let areaBusiness: SeededBusiness;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  const seeded = await seedTestBusinesses(t.db);
  business = seeded.first;
  areaBusiness = seeded.second;
  providers = createFakeProviders();
});
afterAll(() => t.close());

let clock = new Date('2026-10-20T10:00:00Z').getTime();
const now = () => new Date(clock);
const later = (ms: number) => void (clock += ms);
const QUIET_MS = 8_000;

let serial = 720;
const mobile = () => `+447700900${serial++}`;

type Step = { tools: { name: string; input: Record<string, unknown> }[] } | { final: unknown };
const final = { final: { rationale: 'Asked the one open question.', outcome: 'replied', declined: false } };

/**
 * The router's part in each inbound turn beside the lead agent: the intake's opt-out and channel
 * preference reading (decision 061), then the route the desk keeps its requests from.
 */
const readsEveryTurn = (call: { system: string }) =>
  call.system === COMMUNICATION_SYSTEM ? { communication: { kind: 'none', confidence: 1 } } : routerReading();
/** The calls the lead agent itself made. */
const leadCalls = (client: FakeModelClient) => client.calls.filter((c) => c.role !== 'router');

/**
 * A scripted lead agent: each turn records the postcode and asks one question, then closes. The
 * brief's extraction pass is answered when `extraction` is given; otherwise it fails and is skipped.
 */
function scriptedLead(questions: string[], extraction?: unknown, turnKind?: string) {
  let turn = 0;
  return new FakeModelClient({
    router: turnKind
      ? (call: { system: string }) =>
          call.system === COMMUNICATION_SYSTEM
            ? { communication: { kind: 'none', confidence: 1 } }
            : routerReading({ turnKind })
      : readsEveryTurn,
    // The pass runs beside the loop, so on a first turn it chooses the category itself.
    ...(extraction
      ? {
          specialist: ({ user }: { user: string }) =>
            user.startsWith('Choose the job category') ? { category: 'tap_replacement' } : extraction,
        }
      : {}),
    lead: ({ messages }) => {
      const last = messages?.at(-1);
      if (last?.role === 'tool_results') return final;
      const question = questions[turn++] ?? 'Thanks.';
      return {
        tools: [
          {
            name: 'update_brief',
            input: {
              category: 'tap_replacement',
              fields: [{ key: 'postcode', value: 'NG9 2AB', confidence: 0.95, evidence_message: 1 }],
            },
          },
          { name: 'send_message', input: { text: question, template: null } },
        ],
      } satisfies Step;
    },
  });
}

const worker = (client: FakeModelClient): DeskWorkerDeps => ({
  providers,
  now,
  desk: { client },
  leadAgent: true,
});

async function writesIn(from: string, body: string) {
  const sid = `SM${randomUUID().replaceAll('-', '')}`;
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${from}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      providerMessageId: sid,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  return { ...arrived, sid };
}

/** A gate's pass as the domain writes one (`gate`, @handy-os/domain), for a log written directly. */
const passed = {
  verdict: 'pass' as const,
  reason: 'ben_marked_scoped' as const,
  next: 'quote' as const,
  category: null,
  taxonomyVersion: GATE_TAXONOMY.version,
  missing: [],
  questionsRemaining: 0,
  reopened: false,
};

const wiresTo = (to: string) =>
  providers.messaging.sent.filter((m) => m.to === `whatsapp:${to}` || m.to === to);

describe('the lead agent in the worker', () => {
  it('answers a lead from the synced state config, through the gate, with its decisions logged', async () => {
    const phone = mobile();
    const said = (value: unknown) => ({ value, basis: 'said', message: 1 });
    const client = scriptedLead(['Thanks. Is it a mixer tap with one lever?'], {
      statements: [],
      fields: [
        { key: 'postcode', ...said('NG9 2AB') },
        { key: 'job_type', ...said('repair dripping tap') },
      ],
      flags: [],
      counts: [],
      terms: [{ fact: 'room', ...said('kitchen') }],
    });
    await writesIn(phone, 'My kitchen tap drips all the time. NG9 2AB');
    later(QUIET_MS);
    const pass = await workDeskQueue(t.db, business, worker(client));
    expect(pass.turns[0]?.outcome).toMatchObject({ outcome: 'handled', result: { delivered: true } });
    expect(wiresTo(phone).map((m) => m.body)).toEqual(['Thanks. Is it a mixer tap with one lever?']);
    // The loop's two rounds, and beside them the brief's extraction pass, which chooses the category
    // first; no lane, specialist lane or composer.
    expect(
      leadCalls(client)
        .map((c) => c.role)
        .sort(),
    ).toEqual(['lead', 'lead', 'specialist', 'specialist']);

    const synced = await withBusiness(t.db, business, (scope) => loadStateConfig(scope));
    expect([...synced.keys()].sort()).toEqual(
      loadStateConfigFile()
        .entries.map((e) => e.state)
        .sort(),
    );

    const caseFileId = await openCaseOf(phone);
    // The intake's opt-out reading is logged beside the agent's decisions.
    const log = (await withBusiness(t.db, business, (scope) => readDecisionLog(scope, caseFileId))).filter(
      (d) => d.action !== 'communication.classified',
    );
    expect(log.map((d) => [d.action, d.agent, d.autonomyLevel])).toEqual([
      ['update_brief', 'lead', 'auto'],
      ['send_message', 'lead', 'auto'],
      ['update_brief', 'lead', 'auto'],
      ['turn.replied', 'lead', 'auto'],
    ]);
    expect(log.every((d) => d.rationale === 'Asked the one open question.')).toBe(true);
    // The extraction's brief is on the record, with the confidence its basis gives.
    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, caseFileId));
    const facts = stored!.file.facts.filter((f) => f.by === 'agent:lead');
    expect(facts.findLast((f) => f.key === 'job_type')).toMatchObject({
      value: 'repair dripping tap',
      confidence: 0.95,
    });
    expect(facts.findLast((f) => f.key === 'brief_note:room')).toMatchObject({ value: '"kitchen"' });
  });

  // A company marks a commercial customer on Ben's desk (ruling 159), and the lead agent's turn is the
  // one production takes.
  it('keeps the company a customer names on their conversation', async () => {
    const phone = mobile();
    const client = new FakeModelClient({
      router: (call) =>
        call.system === COMMUNICATION_SYSTEM
          ? { communication: { kind: 'none', confidence: 1 } }
          : routerReading({ companyName: 'Example Joinery Ltd' }),
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? final
          : { tools: [{ name: 'send_message', input: { text: 'Is it a mixer tap?', template: null } }] },
    });
    await writesIn(phone, 'This is Example Joinery Ltd, our kitchen tap drips. NG9 2AB');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    const caseFileId = await openCaseOf(phone);
    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, caseFileId));
    expect(stored!.file.parties.map((party) => party.companyName)).toEqual(['Example Joinery Ltd']);
  });

  // The journey map's S5: a customer who texts asked to email photos and was told we cannot give out
  // an email address. The desk gives their own desk address, and what they email there is on their case.
  it('gives a texting customer their own desk address, and the photo they email there lands on their case', async () => {
    const phone = mobile();
    const client = new FakeModelClient({
      router: readsEveryTurn,
      lead: ({ user, messages }) => {
        if (messages?.at(-1)?.role === 'tool_results') return final;
        const desk = /desk email: ([^;\s]+)/.exec(user)?.[1];
        return {
          tools: [
            {
              name: 'send_message',
              input: { text: `Yes, email them to ${desk} and we'll have a look.`, template: null },
            },
          ],
        };
      },
    });
    const texted = await receiveMessage(
      t.db,
      business,
      {
        channel: 'sms',
        from: phone,
        to: business.businessPhone,
        body: "My garden gate has dropped. I can't send photos by text, can I email them?",
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now },
    );
    if (texted.outcome !== 'recorded') throw new Error(texted.outcome);
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    const [mailbox, domain] = business.businessEmail.split('@');
    const reply = wiresTo(phone).at(-1)?.body ?? '';
    const desk = new RegExp(`${mailbox}\\+[0-9a-hjkmnp-tv-z]{8}@${domain}`).exec(reply)?.[0];
    expect(reply).toBe(`Yes, email them to ${desk} and we'll have a look.`);

    const id = randomUUID();
    providers.email.inbox.set(id, {
      id,
      from: `gate.owner.${serial++}@example.invalid`,
      to: [desk!],
      subject: 'Gate photos',
      text: 'Here you go',
      html: null,
      headers: {},
      messageId: `<${id}@mail.example.invalid>`,
      attachments: [
        { id: 'p1', filename: 'gate.jpg', contentType: 'image/jpeg', size: 300_000, inline: false },
      ],
    });
    expect(
      await receiveEmail(t.db, business, { emailId: id }, { email: providers.email, now }),
    ).toMatchObject({
      outcome: 'recorded',
      partyId: texted.partyId,
      conversationId: texted.conversationId,
      documents: 1,
    });
  });

  it('shows the agent every approved knowledge-base entry and never a draft', async () => {
    const by = systemActor('test');
    const approved = await withBusiness(t.db, business, async (scope) => {
      const area = (await listKnowledgeBase(scope)).find((e) => e.key === 'area_covered')!;
      await markKnowledgeFactChecked(scope, area.id, by);
      return approveKnowledgeEntry(scope, area.id, area.draft!, by, () => true);
    });
    const phone = mobile();
    const client = scriptedLead(['Is it a mixer tap with one lever?']);
    await writesIn(phone, 'Do you cover Beeston? My kitchen tap drips all the time. NG9 2AB');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    const system = leadCalls(client).find((c) => c.role === 'lead')!.system;
    // Its {area_summary} is filled in from the current value.
    expect(system).toContain(
      `[kb:area_covered] ${approved.question} We cover ${areaSummaryWords(DEFAULT_SERVICE_AREAS)}.`,
    );
    const materials = KNOWLEDGE_BASE_SEED.entries.find((e) => e.key === 'materials')!;
    expect(system).toContain(`[kb:materials] ${materials.question} ${materials.words}`);
    const drafts = (await withBusiness(t.db, business, listKnowledgeBase)).filter(
      (e) => e.status === 'draft',
    );
    expect(drafts.length).toBeGreaterThan(0);
    for (const draft of drafts) {
      expect(system).not.toContain(`[kb:${draft.key}]`);
      expect(system).not.toContain(draft.draft!.words);
    }
  });

  // Golden scenarios 116 and 162 replay 23 Oct 2026 with this policy: the desk reads its cover on its
  // own clock, not the computer's, and still never says a policy that has ended by then.
  it("says the insurance cover current on the desk's own day, and none once that policy has ended", async () => {
    const by = systemActor('test');
    await setTestSetting(
      t.db,
      business,
      'insurance.policy',
      {
        insurer: 'AXA',
        validFrom: '2026-01-01',
        validUntil: '2026-12-31',
        limits: ['£2 million public liability'],
      },
      now(),
    );
    await withBusiness(t.db, business, async (scope) => {
      const insurance = (await listKnowledgeBase(scope)).find((e) => e.key === 'insurance')!;
      await markKnowledgeFactChecked(scope, insurance.id, by);
      await approveKnowledgeEntry(scope, insurance.id, insurance.draft!, by, () => true);
    });
    const insured =
      "[kb:insurance] Are you insured? Yes, we're fully insured: £2 million public liability, underwritten by AXA, and everyone we send is DBS checked.";
    const was = clock;
    onTestFinished(() => {
      clock = was;
    });
    const systemOn = async (day: string) => {
      clock = Date.parse(day);
      const client = scriptedLead(['Is the bath tap dripping from the spout, or round the handle?']);
      await writesIn(mobile(), 'Before I go any further, are you insured? NG2 5AA');
      later(QUIET_MS);
      await workDeskQueue(t.db, business, worker(client));
      return leadCalls(client).find((c) => c.role === 'lead')!.system;
    };
    expect(await systemOn('2026-10-23T09:15:00Z')).toContain(insured);
    // The day after the cover ended: the entry is not shown at all, so no reply can cite it.
    expect(await systemOn('2027-01-01T09:15:00Z')).not.toContain('[kb:insurance]');
  });

  it('allocates unique steps when an unbooked date change falls through to the lead loop', async () => {
    const phone = mobile();
    const client = new FakeModelClient({
      router: readsEveryTurn,
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? final
          : {
              tools: [
                {
                  name: 'flag_human',
                  input: {
                    reason: 'customer_request',
                    note: 'Customer asks to reschedule without a booking.',
                  },
                },
                { name: 'send_message', input: { text: 'Ben will help with your request.', template: null } },
              ],
            },
    });
    await writesIn(phone, 'I need to reschedule');
    later(QUIET_MS);
    const pass = await workDeskQueue(t.db, business, worker(client));
    expect(pass.turns[0]?.outcome).toMatchObject({ outcome: 'handled', result: { delivered: true } });
    expect(wiresTo(phone).map((message) => message.body)).toEqual(['Ben will help with your request.']);
    const caseFileId = await openCaseOf(phone);
    // The intake's opt-out reading is logged beside the agent's decisions.
    const log = (await withBusiness(t.db, business, (scope) => readDecisionLog(scope, caseFileId))).filter(
      (d) => d.action !== 'communication.classified',
    );
    expect(log.map((decision) => decision.action)).toEqual([
      'turn.date_picker',
      'flag_human',
      'send_message',
      'turn.replied',
    ]);
    const keys = await t.admin<{ key: string }>(
      `select idempotency_key as key from events where business_id = $1 and subject_id = $2 and type = 'agent.decided' order by seq`,
      [business.businessId, caseFileId],
    );
    expect(keys.map((row) => Number(row.key.split(':').at(-1)))).toEqual([1, 2, 3, 4]);
    expect(new Set(keys.map((row) => row.key.slice(0, row.key.lastIndexOf(':')))).size).toBe(1);
  });

  // Scoreboard 3, golden 120: the lead's question for Ben beside a reply held the turn as well.
  it("puts the lead's question for Ben beside a sent reply on a card that holds nothing", async () => {
    const phone = mobile();
    const client = new FakeModelClient({
      router: readsEveryTurn,
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? final
          : {
              tools: [
                {
                  name: 'flag_human',
                  input: {
                    reason: 'question_for_ben',
                    note: 'Turned down the boiler service; approve dropping it.',
                  },
                },
                {
                  name: 'send_message',
                  input: { text: 'We can fit the curtain pole. How wide is it?', template: null },
                },
              ],
            },
    });
    const arrived = await writesIn(phone, 'Can you service my boiler and put up a curtain pole?');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    expect(wiresTo(phone).map((message) => message.body)).toEqual([
      'We can fit the curtain pole. How wide is it?',
    ]);
    const caseFileId = await openCaseOf(phone);
    const [file] = await t.admin<{ record: { held: unknown[] } }>(
      'select record from case_files where business_id = $1 and id = $2',
      [business.businessId, caseFileId],
    );
    expect(file!.record.held).toEqual([]);
    const cards = await t.admin<{ reason: string; key: string }>(
      `select reason, public_key as key from exceptions
        where business_id = $1 and conversation_id = $2 and reason = 'lead_flag'`,
      [business.businessId, arrived.conversationId],
    );
    expect(cards).toEqual([{ reason: 'lead_flag', key: expect.stringMatching(/^lead_flag:/) }]);
  });

  // The sweep's live run, 26 Oct 2026: a turn whose gate passed twice (reopened by the quoter, then
  // ready again) failed every retry on its second `gate.verdict` under the same key.
  it('logs a gate that passed twice in one turn under two keys, and once on a retry', async () => {
    const phone = mobile();
    await writesIn(phone, 'My kitchen tap drips');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(scriptedLead(['Is it a mixer tap?'])));
    const caseFileId = await openCaseOf(phone);
    const real = leadAgentFor(t.db, business, now);
    const turn = { turnId: randomUUID(), runId: `run-${randomUUID()}`, jobId: null };
    type Log = Parameters<NonNullable<typeof real.recordTurn>>;
    const verdict: Log[2][number] = {
      kind: 'gate',
      decision: { kind: 'verdict', result: { ...passed, missing: [] } },
    };
    const file = { id: caseFileId } as Log[0];
    await real.recordTurn!(file, turn, [verdict, verdict]);
    await real.recordTurn!(file, turn, [verdict, verdict]);
    const keys = await t.admin<{ key: string }>(
      `select idempotency_key as key from events where business_id = $1 and subject_id = $2
          and type = 'agent.decided' and idempotency_key like $3 order by seq`,
      [business.businessId, caseFileId, `%${turn.turnId}:gate%`],
    );
    expect(keys.map((row) => row.key.split(':').at(-1))).toEqual(['gate.verdict', 'gate.verdict.2']);
  });

  // HAO-1117: production enrich moves a file onto the booked block once its job is scheduled, so the
  // decision record names the skill the pass ran on, not the one the stored file's stage implies.
  it('records a decision under the skill the enriched pass ran on', async () => {
    const phone = mobile();
    await writesIn(phone, 'My kitchen tap drips');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(scriptedLead(['Is it a mixer tap?'])));
    const caseFileId = await openCaseOf(phone);
    const [{ job_id: jobId } = { job_id: '' }] = await t.admin<{ job_id: string }>(
      'select job_id from case_files where business_id = $1 and id = $2',
      [business.businessId, caseFileId],
    );
    expect(jobId).toBeTruthy();
    const decided = (jobStage: string) =>
      t
        .admin<{ skill: string }>(
          `select payload->>'skill' as skill from events where business_id = $1 and subject_id = $2
            and type = 'agent.decided' and payload->>'action' = 'send_message' order by seq`,
          [business.businessId, caseFileId],
        )
        .then((rows) => ({ jobStage, skills: rows.map((row) => row.skill) }));
    const first = await decided('scoping');
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'scheduled' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: systemActor('test'),
        subjectId: jobId,
        jobId,
        payload: { from: 'scoping', to: 'scheduled' },
        idempotencyKey: `test:scheduled:${jobId}`,
      });
    });
    await writesIn(phone, 'What time will they arrive?');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(scriptedLead(['Between 9 and 11.'])));
    const after = await decided('scheduled');
    expect(after.skills.length).toBeGreaterThan(first.skills.length);
    expect(after.skills.at(-1)).toBe('job_day');
    expect(first.skills.at(-1)).not.toBe('job_day');
  });

  // HAO-651 review: the event record cannot be erased, so the name event's key must hold no name,
  // and a customer who corrects a name and then goes back to the first one is a new event each time.
  it('saves a name that changes and changes back, with no name in any event key', async () => {
    const phone = mobile();
    const arrived = await writesIn(phone, 'My kitchen tap drips');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(scriptedLead(['Is it a mixer tap?'])));
    const caseFileId = await openCaseOf(phone);
    const real = leadAgentFor(t.db, business, now);
    const file = { id: caseFileId } as Parameters<NonNullable<typeof real.nameCustomer>>[0];
    const id = arrived.partyId;
    for (const name of ['Karen Doyle', 'Karen Doyle-Smith', 'Karen Doyle'])
      await real.nameCustomer!(file, id, name, randomUUID());
    const keys = await t.admin<{ key: string }>(
      `select idempotency_key as key from events where business_id = $1 and subject_id = $2
          and type = 'party.name_confirmed'`,
      [business.businessId, id],
    );
    expect(keys).toHaveLength(3);
    for (const { key } of keys) expect(key).not.toMatch(/karen|doyle/i);
  });

  // HAO-723: the lead's tag goes through the one writer, only while the offer is live, once per job.
  it('tags the case’s job with the live offer once, and not when no offer is live', async () => {
    const phone = mobile();
    await writesIn(phone, 'My kitchen tap drips');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(scriptedLead(['Is it a mixer tap?'])));
    const caseFileId = await openCaseOf(phone);
    const [{ job_id: jobId } = { job_id: '' }] = await t.admin<{ job_id: string }>(
      'select job_id from case_files where business_id = $1 and id = $2',
      [business.businessId, caseFileId],
    );
    const file = { id: caseFileId } as Parameters<
      NonNullable<ReturnType<typeof leadAgentFor>['tagOffer']>
    >[0];
    const read = () =>
      t.admin<{ offer_key: string | null; events: string }>(
        `select j.offer_key, (select count(*) from events e where e.subject_id = j.id and e.type = 'job.offer_tagged')::text as events
           from jobs j where j.business_id = $1 and j.id = $2`,
        [business.businessId, jobId],
      );
    const closed = leadAgentFor(t.db, business, () => new Date('2026-12-25T10:00:00Z'));
    await closed.tagOffer!(file, jobId);
    expect(await read()).toEqual([{ offer_key: null, events: '0' }]);
    const open = leadAgentFor(t.db, business, () => new Date('2026-12-10T10:00:00Z'));
    await open.tagOffer!(file, jobId);
    await open.tagOffer!(file, jobId);
    expect(await read()).toEqual([{ offer_key: 'christmas-2026', events: '1' }]);
  });

  // The owner's approved plan: quote questions are no hand-off, to Ben or to the handyman.
  it('hands no quote question to the handyman, and answers the customer itself', async () => {
    const phone = mobile();
    let calls = 0;
    const client = new FakeModelClient({
      router: readsEveryTurn,
      lead: () =>
        calls++ === 0
          ? {
              tools: [
                {
                  name: 'escalate',
                  input: { target: 'handyman', reason: 'quote_clarification', note: 'Clarify the quote' },
                },
                {
                  name: 'send_message',
                  input: { text: 'Is it the kitchen tap or the bathroom one?', template: null },
                },
              ],
            }
          : final,
    });
    const arrived = await writesIn(phone, 'Does the price cover the tap?');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    expect(wiresTo(phone).map((message) => message.body)).toEqual([
      'Is it the kitchen tap or the bathroom one?',
    ]);
    const [file] = await t.admin<{
      record: { held: unknown[]; turns: { id: string; handledBy?: string }[] };
    }>('select record from case_files where business_id = $1 and id = $2', [
      business.businessId,
      await openCaseOf(phone),
    ]);
    expect(file!.record.held).toEqual([]);
    expect(file!.record.turns.find((turn) => turn.id === arrived.turnId)?.handledBy).not.toMatch(/^routed:/);
  });

  // The owner's rule: a customer who asks for a call before paying reaches Ben, and once they have paid
  // it reaches the handyman who holds the job.
  it('rings Ben for a call asked for before paying, and passes one asked for once paid to the job’s handyman', async () => {
    const voice = createFakeVoiceProvider();
    await withBusiness(t.db, business, (scope) =>
      writeSetting(scope, { key: 'call.ben_e164', value: '+441632960811', by: systemActor('test') }),
    );
    await setTestSetting(t.db, business, 'call.pool_numbers', ['+447700900996'], now());
    const phone = mobile();
    const ask = 'Can you give me a ring about it now?';
    const client = scriptedLead(['Is it the kitchen tap or the bathroom one?']);
    const asked = new FakeModelClient({
      router: callRepliesRead({ [ask]: 'now' }, readsEveryTurn),
      lead: () => final,
    });
    const deps = (models: FakeModelClient): DeskWorkerDeps => ({
      ...worker(models),
      bridge: { providers, voice, now, publicBaseUrl: 'https://api.handy.example.invalid' },
    });
    await writesIn(phone, 'My kitchen tap is leaking');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, deps(client));
    const caseId = await openCaseOf(phone);

    later(60_000);
    await writesIn(phone, ask);
    later(QUIET_MS);
    await workDeskQueue(t.db, business, deps(asked));
    // Nothing rings until the office taps Ready on its heads-up; no Pushover is wired here, so the
    // tap is the queue's ring claim itself.
    expect(voice.placed).toEqual([]);
    const [{ bridge_id: bridgeId } = { bridge_id: '' }] = await t.admin<{ bridge_id: string }>(
      `select record->'callOffer'->>'bridgeId' as bridge_id from case_files where business_id = $1 and id = $2`,
      [business.businessId, caseId],
    );
    await ringWaitingCall(
      t.db,
      business,
      { bridgeId, via: 'ready', attempt: 0 },
      { providers, voice, now, publicBaseUrl: 'https://api.handy.example.invalid' },
    );
    expect(voice.placed.map((call) => call.to)).toEqual(['+441632960811']);

    const [{ job_id: jobId } = { job_id: '' }] = await t.admin<{ job_id: string }>(
      'select job_id from case_files where business_id = $1 and id = $2',
      [business.businessId, caseId],
    );
    await paidAndHeld(jobId, business.parties.contractor);
    later(60_000);
    const paid = await writesIn(phone, ask);
    later(QUIET_MS);
    const pass = await workDeskQueue(t.db, business, deps(asked));
    expect(pass.turns.find((turn) => turn.turnId === paid.turnId)?.outcome).toMatchObject({
      outcome: 'routed',
      contractorPartyId: business.parties.contractor,
    });
    expect(voice.placed).toHaveLength(1);
    expect(
      await t.admin(
        `select payload->>'kind' as kind, payload->>'contractorPartyId' as who from queue.jobs
          where business_id = $1 and type = 'handyman.notify' and payload->>'jobId' = $2`,
        [business.businessId, jobId],
      ),
    ).toEqual([{ kind: 'customer_message', who: business.parties.contractor }]);
  });

  it('blocks NG2 quoting when the saved business area is NG1 and turns the case away', async () => {
    await withBusiness(t.db, areaBusiness, (scope) =>
      setServiceAreas(scope, [{ name: 'Nottingham', districts: ['NG1'], places: [] }], {
        by: systemActor('test'),
      }),
    );
    const stored = await withBusiness(t.db, areaBusiness, (scope) =>
      loadCaseFile(scope, areaBusiness.caseFileId),
    );
    if (!stored) throw new Error('missing seed case');
    const c: LeadCase = {
      caseId: stored.file.id,
      jobId: areaBusiness.jobId,
      state: 'chat_scoping',
      thread: [],
      channel: 'whatsapp',
      window: { open: true },
      identity: { proven: true },
      workingHours: true,
      brief: { category: null, fields: {}, questions: [] },
      questionsAsked: 0,
      callOffered: false,
      prefersText: false,
      spokeToPerson: false,
      quote: null,
      repliesToday: 0,
      humanHoldsThread: false,
    };
    c.thread = [{ n: 1, from: 'customer', text: 'NG2 1AA', at: null, media: [] }];
    c.jobStage = 'chat_scoping';
    c.location = 'NG2 1AA';
    c.brief.fields.postcode = { value: 'NG2 1AA', confidence: 1, evidence: 1 };
    const ctx: LeadToolContext = {
      leadCase: c,
      config: stateConfigMap().get('chat_scoping')!,
      ports: leadAgentFor(t.db, areaBusiness, now).ports(stored.file, c),
      state: { reply: null, slots: [], quotePence: [], quoteLink: null },
      effects: [],
      now: now(),
    };
    delete c.brief.fields.postcode;
    const recorded = await runLeadTool(
      'update_brief',
      {
        category: null,
        fields: [{ key: 'postcode', value: 'NG2 1AA', confidence: 1, evidence_message: 1 }],
      },
      ctx.config.tools,
      ctx,
    );
    expect(recorded.result).toMatchObject({
      proposed: 'not_serviceable',
      note: expect.stringMatching(/can't take this one on.*no quote/),
    });
    expect(c.brief.fields.postcode).toMatchObject({ value: 'NG2 1AA' });
    expect(ctx.effects).toContainEqual({ kind: 'transition', to: 'not_serviceable', autonomy: 'auto' });
    ctx.effects.length = 0;
    await runLeadTool('transition', { to_stage: 'ready' }, ctx.config.tools, ctx);
    expect(ctx.effects).toEqual([{ kind: 'transition', to: 'not_serviceable', autonomy: 'auto' }]);
    expect(await ctx.ports.serviceArea!('NG1 1AA')).toBe(true);
    expect(await ctx.ports.serviceArea!('NG10 1AA')).toBe(false);
    c.brief.fields.postcode = { value: 'NG1 1AA', confidence: 1, evidence: 1 };
    c.jobType = 'replace tap';
    ctx.ports.gate = () => ({ pass: true, missing: [] });
    ctx.effects.length = 0;
    await runLeadTool('transition', { to_stage: 'ready' }, ctx.config.tools, ctx);
    expect(ctx.effects).toEqual([{ kind: 'transition', to: 'ready', autonomy: 'auto' }]);
  });

  // Golden 121's branch: "Allestree, DE22 2AA" up front, inside the area. Under the approved plan
  // for quotes to send themselves (December 2026) a job nobody can be offered raises no card.
  it('raises no card as an in-area postcode lands', async () => {
    await withBusiness(t.db, areaBusiness, (scope) =>
      setServiceAreas(
        scope,
        [
          { name: 'Nottingham', districts: ['NG1'], places: [] },
          { name: 'Derby', districts: ['DE22'], places: ['Allestree'] },
        ],
        { by: systemActor('test') },
      ),
    );
    const stored = await withBusiness(t.db, areaBusiness, (scope) =>
      loadCaseFile(scope, areaBusiness.caseFileId),
    );
    if (!stored) throw new Error('missing seed case');
    const { jobId } = await withBusiness(t.db, areaBusiness, (scope) =>
      openEnquiryJob(scope, { customerPartyId: areaBusiness.parties.customer, by: systemActor('test') }),
    );
    const c = leadCaseOf(
      stored.file,
      stored.file.turns.find((turn) => turn.direction === 'inbound')!,
      stored.file.parties[0]!,
      { now: now(), jobId },
    );
    const ctx: LeadToolContext = {
      leadCase: c,
      config: stateConfigMap().get('chat_scoping')!,
      ports: leadAgentFor(t.db, areaBusiness, now).ports(stored.file, c),
      state: { reply: null, slots: [], quotePence: [], quoteLink: null },
      effects: [],
      now: now(),
    };
    const cards = () =>
      t.admin<{ kind: string; reason: string }>(
        'select kind, reason from exceptions where business_id = $1 and public_key = $2',
        [areaBusiness.businessId, `unassigned:${jobId}`],
      );
    const record = (value: string) =>
      runLeadTool(
        'update_brief',
        { category: null, fields: [{ key: 'postcode', value, confidence: 1, evidence_message: 1 }] },
        ctx.config.tools,
        ctx,
      );
    await record('DE22 2AA');
    expect(await cards()).toEqual([]);
  });

  // The fix asked for on 30 Nov 2026: with nobody eligible the reply says the desk will come back to
  // her and promises no price. The approved plan for quotes to send themselves (December 2026) raises
  // no card for it.
  it('covers a job only while a handyman is eligible for it, raising no card', async () => {
    const vet = (approved: boolean, at: Date) =>
      withBusiness(t.db, areaBusiness, (scope) =>
        vetHandyman(
          scope,
          {
            partyId: areaBusiness.parties.contractor,
            approved,
            insuredUntil: '2027-10-01',
            by: systemActor('test'),
          },
          at,
        ),
      );
    await withBusiness(t.db, areaBusiness, (scope) =>
      setServiceAreas(scope, [{ name: 'Nottingham', districts: ['NG1'], places: [] }], {
        by: systemActor('test'),
      }),
    );
    const stored = await withBusiness(t.db, areaBusiness, (scope) =>
      loadCaseFile(scope, areaBusiness.caseFileId),
    );
    if (!stored) throw new Error('missing seed case');
    const { jobId } = await withBusiness(t.db, areaBusiness, (scope) =>
      openEnquiryJob(scope, { customerPartyId: areaBusiness.parties.customer, by: systemActor('test') }),
    );
    const c = leadCaseOf(
      stored.file,
      stored.file.turns.find((turn) => turn.direction === 'inbound')!,
      stored.file.parties[0]!,
      { now: now(), jobId },
    );
    const ports = leadAgentFor(t.db, areaBusiness, now).ports(stored.file, c);
    const ctx: LeadToolContext = {
      leadCase: c,
      config: stateConfigMap().get('chat_scoping')!,
      ports,
      state: { reply: null, slots: [], quotePence: [], quoteLink: null },
      effects: [],
      now: now(),
    };
    const record = () =>
      runLeadTool(
        'update_brief',
        {
          category: null,
          fields: [{ key: 'postcode', value: 'NG1 1AA', confidence: 1, evidence_message: 1 }],
        },
        ctx.config.tools,
        ctx,
      );
    await record();
    expect(await ports.coverage!()).toBe(true);
    // A vetting's event is keyed by its instant: two need two, and neither may be after the clock.
    await vet(false, new Date(now().getTime() - 1));
    try {
      await record();
      expect(await ports.coverage!()).toBe(false);
      expect(
        await t.admin('select reason from exceptions where business_id = $1 and public_key = $2', [
          areaBusiness.businessId,
          `unassigned:${jobId}`,
        ]),
      ).toEqual([]);
    } finally {
      await vet(true, now());
    }
  });

  it('reads stored case notes only for a proven contact', async () => {
    const stored = await withBusiness(t.db, business, async (scope) => {
      const held = await loadCaseFile(scope, business.caseFileId);
      if (!held) throw new Error('missing seed case');
      const item = holdItem(held.file, {
        approver: { kind: 'human', id: 'ben' },
        asked: 'Access arrangements',
        reason: 'confirm access',
        missing: { kind: 'row', name: 'access' },
      });
      if (!item.ok) throw new Error('item refused');
      noteOnItem(held.file, item.value.id, { note: 'Use the side gate for access.' });
      return saveCaseFile(scope, held, { by: systemActor('test'), now: now() });
    });
    const leadCase: LeadCase = {
      caseId: stored.file.id,
      jobId: business.jobId,
      state: 'booked',
      thread: [],
      channel: 'whatsapp',
      window: { open: true },
      identity: { proven: true },
      workingHours: true,
      brief: { category: null, fields: {}, questions: [] },
      questionsAsked: 0,
      callOffered: false,
      prefersText: false,
      spokeToPerson: false,
      quote: null,
      repliesToday: 0,
      humanHoldsThread: false,
    };
    const ctx: LeadToolContext = {
      leadCase,
      config: stateConfigMap().get('booked')!,
      ports: leadAgentFor(t.db, business, now).ports(stored.file, leadCase),
      state: { reply: null, slots: [], quotePence: [], quoteLink: null },
      effects: [],
      now: now(),
    };
    expect((await runLeadTool('read_case_notes', {}, ctx.config.tools, ctx)).result).toEqual({
      notes: ['Use the side gate for access.'],
    });
    leadCase.identity.proven = false;
    expect((await runLeadTool('read_case_notes', {}, ctx.config.tools, ctx)).refused).toMatch(
      /identity is not proven/,
    );
  });

  // HAO-525 part 3: the customer sees "typing" while the desk writes, against their newest message.
  describe('the typing indicator', () => {
    const typingTo = (phone: string) => providers.messaging.typing.filter((shown) => shown.to === phone);

    it('names the newest message of a burst, and stops showing while a person holds the thread', async () => {
      const phone = mobile();
      const client = scriptedLead([
        'Thanks. Is it a mixer tap with one lever?',
        'Can you get under the sink?',
      ]);
      await writesIn(phone, 'My kitchen tap drips.');
      const newest = await writesIn(phone, 'It is NG9 2AB');
      later(QUIET_MS);
      await workDeskQueue(t.db, business, worker(client));
      expect(typingTo(phone)).toEqual([{ to: phone, messageId: newest.sid }]);

      const ben = partyActor(business.parties.operator);
      await withBusiness(t.db, business, (scope) =>
        takeThread(scope, {
          conversationId: newest.conversationId,
          by: ben,
          idempotencyKey: `take-typing:${phone}`,
        }),
      );
      await writesIn(phone, 'Single lever mixer');
      later(QUIET_MS);
      await workDeskQueue(t.db, business, worker(client));
      expect(typingTo(phone)).toHaveLength(1);
    });

    it('shows nothing to a customer who has opted out', async () => {
      const phone = mobile();
      const client = scriptedLead(['Thanks. Is it a mixer tap with one lever?']);
      const first = await writesIn(phone, 'My kitchen tap drips. NG9 2AB');
      later(QUIET_MS);
      await workDeskQueue(t.db, business, worker(client));
      expect(typingTo(phone)).toHaveLength(1);

      const [identifier] = await t.admin<{ id: string }>(
        `select id from party_identifiers where party_id = $1 and kind = 'phone_e164'`,
        [first.partyId],
      );
      await withBusiness(t.db, business, (scope) =>
        recordOptOut(scope, {
          partyId: first.partyId,
          identifierId: identifier!.id,
          scope: 'all',
          by: partyActor(first.partyId),
        }),
      );
      await writesIn(phone, 'Single lever mixer');
      later(QUIET_MS);
      await workDeskQueue(t.db, business, worker(client));
      expect(typingTo(phone)).toHaveLength(1);
    });

    it('shows nothing on a message the router reads as asking nothing', async () => {
      const phone = mobile();
      await writesIn(phone, 'I will send photos tonight');
      later(QUIET_MS);
      await workDeskQueue(t.db, business, worker(scriptedLead(['Thanks.'], undefined, 'promise_of_more')));
      expect(typingTo(phone)).toEqual([]);
    });

    it('shows nothing while the ladder holds every reply for Ben', async () => {
      const phone = mobile();
      const key = autonomySettingKey('send_message', null);
      const setLevel = (value: 'approve' | 'auto') =>
        withBusiness(t.db, business, (scope) => writeSetting(scope, { key, value, by: systemActor('test') }));
      await setLevel('approve');
      try {
        await writesIn(phone, 'My kitchen tap drips. NG9 2AB');
        later(QUIET_MS);
        await workDeskQueue(t.db, business, worker(scriptedLead(['Thanks.'])));
      } finally {
        await setLevel('auto');
      }
      expect(typingTo(phone)).toEqual([]);
    });

    it('reports a failed typing call and still sends the reply', async () => {
      const phone = mobile();
      const failed: string[] = [];
      const showTyping = providers.messaging.showTyping;
      providers.messaging.showTyping = async () => {
        throw new Error('Twilio typing indicator answered HTTP 403');
      };
      try {
        await writesIn(phone, 'My kitchen tap drips. NG9 2AB');
        later(QUIET_MS);
        await workDeskQueue(t.db, business, {
          ...worker(scriptedLead(['Thanks. Is it a mixer tap with one lever?'])),
          typingFailed: (line) => void failed.push(line),
        });
      } finally {
        providers.messaging.showTyping = showTyping;
      }
      expect(failed).toEqual(['typing indicator failed: Twilio typing indicator answered HTTP 403']);
      expect(wiresTo(phone).map((m) => m.body)).toEqual(['Thanks. Is it a mixer tap with one lever?']);
    });

    it('is off when the worker switches it off', async () => {
      const phone = mobile();
      await writesIn(phone, 'My kitchen tap drips. NG9 2AB');
      later(QUIET_MS);
      await workDeskQueue(t.db, business, {
        ...worker(scriptedLead(['Thanks. Is it a mixer tap with one lever?'])),
        typingIndicator: false,
      });
      expect(wiresTo(phone)).toHaveLength(1);
      expect(typingTo(phone)).toEqual([]);
    });
  });

  it('is muted while a person holds the thread, and answers again once released', async () => {
    const phone = mobile();
    const client = scriptedLead(['Thanks. Is it a mixer tap with one lever?', 'Can you get under the sink?']);
    const first = await writesIn(phone, 'My kitchen tap drips. NG9 2AB');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    const ben = partyActor(business.parties.operator);
    await withBusiness(t.db, business, (scope) =>
      takeThread(scope, { conversationId: first.conversationId, by: ben, idempotencyKey: `take:${phone}` }),
    );
    const calls = leadCalls(client).length;

    await writesIn(phone, 'Single lever mixer');
    later(QUIET_MS);
    const muted = await workDeskQueue(t.db, business, worker(client));
    expect(muted.turns[0]?.outcome).toMatchObject({ outcome: 'handled', result: { delivered: false } });
    // Only the intake's opt-out reading runs; the muted agent calls nothing.
    expect(leadCalls(client)).toHaveLength(calls);
    expect(wiresTo(phone)).toHaveLength(1);

    await withBusiness(t.db, business, (scope) =>
      releaseThread(scope, {
        conversationId: first.conversationId,
        by: ben,
        idempotencyKey: `release:${phone}`,
      }),
    );
    await writesIn(phone, 'Any news?');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    expect(wiresTo(phone).map((m) => m.body)).toEqual([
      'Thanks. Is it a mixer tap with one lever?',
      'Can you get under the sink?',
    ]);
    expect(
      (await withBusiness(t.db, business, (scope) => conversationOf(scope, first.partyId)))?.humanHoldsThread,
    ).toBe(false);
  });
});

describe('lead service boundaries', () => {
  it('rejects every lead mutation when its input or claim is obsolete', async () => {
    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, business.caseFileId));
    if (!stored) throw new Error('missing case');
    const turn = stored.file.turns.find((message) => message.direction === 'inbound')!;
    const obsolete = Object.assign(new Error('obsolete input'), { code: 'stale_desk_input' });
    const lead = leadAgentFor(t.db, business, now, undefined, async () => {
      throw obsolete;
    });
    const c: LeadCase = {
      caseId: stored.file.id,
      jobId: business.jobId,
      state: 'booked',
      thread: [],
      channel: 'whatsapp',
      window: { open: true },
      identity: { proven: true },
      workingHours: true,
      brief: { category: null, fields: {}, questions: [] },
      questionsAsked: 0,
      callOffered: false,
      prefersText: false,
      spokeToPerson: false,
      quote: null,
      repliesToday: 0,
      humanHoldsThread: false,
    };
    const before = await withBusiness(t.db, business, (scope) => openCaseFilesOf(scope, stored.partyId));
    await expect(lead.openCase!(stored.file, turn, 'Repair a separate gate')).rejects.toBe(obsolete);
    await expect(lead.ports(stored.file, c).transitionStage!('scoping')).rejects.toBe(obsolete);
    const after = await withBusiness(t.db, business, (scope) => openCaseFilesOf(scope, stored.partyId));
    expect(after.map((entry) => entry.jobId)).toEqual(before.map((entry) => entry.jobId));
    expect(turn.handledBy).toBeUndefined();
  });

  it('uses conversation chronology for earlier locations despite a later save of an old case', async () => {
    const source = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, business.caseFileId));
    if (!source) throw new Error('missing case');
    const files = await withBusiness(t.db, business, async (scope) => {
      const old = structuredClone(source.file);
      old.id = randomUUID();
      old.openedAt = '2026-10-01T10:00:00Z';
      old.job.location = 'NG1 1AA';
      const recent = structuredClone(old);
      recent.id = randomUUID();
      recent.openedAt = '2026-10-02T10:00:00Z';
      recent.stage = 'done';
      recent.job.location = 'NG9 2AB';
      const older = await createCaseFile(scope, {
        file: old,
        conversationId: source.conversationId,
        partyId: source.partyId,
        jobId: null,
        by: systemActor('test'),
      });
      const newer = await createCaseFile(scope, {
        file: recent,
        conversationId: source.conversationId,
        partyId: source.partyId,
        jobId: null,
        by: systemActor('test'),
      });
      await saveCaseFile(scope, older, { by: systemActor('test'), now: new Date('2026-10-27T10:00:00Z') });
      return { older, newer };
    });
    const lead = leadAgentFor(t.db, business, now);
    expect(await lead.earlierLocation!(source.file)).toEqual({
      postcode: 'NG9 2AB',
      caseId: files.newer.file.id,
    });
  });

  it('selects calendar windows before filtering a weekday diary', async () => {
    const at = new Date('2026-10-20T10:00:00Z');
    await withBusiness(t.db, business, async (scope) => {
      for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek++)
        await setStandingDay(
          scope,
          {
            partyId: business.parties.contractor,
            dayOfWeek,
            startTime: '09:00',
            endTime: '18:00',
            isActive: dayOfWeek > 0 && dayOfWeek < 6,
            by: systemActor('test'),
          },
          at,
        );
    });
    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, business.caseFileId));
    if (!stored) throw new Error('missing seed case');
    const leadCase: LeadCase = {
      caseId: stored.file.id,
      jobId: business.jobId,
      state: 'quoted',
      thread: [],
      channel: 'whatsapp',
      window: { open: true },
      identity: { proven: true },
      workingHours: true,
      brief: { category: null, fields: {}, questions: [] },
      questionsAsked: 0,
      callOffered: false,
      prefersText: false,
      spokeToPerson: false,
      quote: null,
      repliesToday: 0,
      humanHoldsThread: false,
    };
    const ports = leadAgentFor(t.db, business, () => at).ports(stored.file, leadCase);
    expect(
      ports.gate!(
        {
          category: 'tap_replacement',
          fields: { postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 1 } },
          questions: [],
        },
        leadCase,
      ),
    ).toEqual({ pass: false, missing: ['job_type', 'tap_type', 'under_sink_access'] });
    const dates = async (within: 'this_week' | 'next_week' | 'two_weeks') =>
      (await ports.proposeSlots!({ jobId: business.jobId, within })).map((s) => s.date);
    expect(await dates('this_week')).toEqual(['2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23']);
    expect(await dates('next_week')).toEqual([
      '2026-10-26',
      '2026-10-27',
      '2026-10-28',
      '2026-10-29',
      '2026-10-30',
    ]);
    expect(await dates('two_weeks')).toEqual([...(await dates('this_week')), ...(await dates('next_week'))]);
    await withBusiness(t.db, business, async (scope) => {
      for (let dayOfWeek = 1; dayOfWeek <= 5; dayOfWeek++)
        await setStandingDay(
          scope,
          {
            partyId: business.parties.contractor,
            dayOfWeek,
            startTime: '09:00',
            endTime: '18:00',
            isActive: dayOfWeek === 1,
            by: systemActor('test'),
          },
          new Date(at.getTime() + 1_000),
        );
    });
    expect(await dates('this_week')).toEqual([]);
    expect(await dates('next_week')).toEqual(['2026-10-26']);
    expect(await dates('two_weeks')).toEqual(['2026-10-26']);
  });

  // Intent: HAO-1822 part 3, `propose_slots` goes through the one placer: unassigned it offers the days
  // the placer's fit accepts for the job's real length, and as built (allocation.strategy as_built) it
  // still offers nothing without a handyman.
  it('proposes slots through the placer when nobody is assigned, and none as built', async () => {
    const at = new Date('2026-10-20T10:00:00Z');
    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, business.caseFileId));
    if (!stored) throw new Error('missing seed case');
    const leadCase = {
      caseId: stored.file.id,
      jobId: business.jobId,
      state: 'quoted',
      thread: [],
      channel: 'whatsapp',
      window: { open: true },
      identity: { proven: true },
      workingHours: true,
      brief: { category: null, fields: {}, questions: [] },
      questionsAsked: 0,
      callOffered: false,
      prefersText: false,
      spokeToPerson: false,
      quote: null,
      repliesToday: 0,
      humanHoldsThread: false,
    } as LeadCase;
    const ports = leadAgentFor(t.db, business, () => at).ports(stored.file, leadCase);
    const dates = async () =>
      (await ports.proposeSlots!({ jobId: business.jobId, within: 'two_weeks' })).map((s) => s.date);
    await withBusiness(t.db, business, async (scope) => {
      for (let dayOfWeek = 1; dayOfWeek <= 5; dayOfWeek++)
        await setStandingDay(
          scope,
          {
            partyId: business.parties.contractor,
            dayOfWeek,
            startTime: '09:00',
            endTime: '18:00',
            isActive: true,
            by: systemActor('test'),
          },
          new Date(at.getTime() - 60_000),
        );
      await releaseLead(scope, business.jobId, systemActor('test'), at, 'reassigned');
      await setAllocationSetting(scope, 'allocation.strategy', 'as_built', systemActor('test'));
    });
    expect(await dates()).toEqual([]);
    await withBusiness(t.db, business, (scope) =>
      setAllocationSetting(scope, 'allocation.strategy', 'full_days', systemActor('test')),
    );
    const offered = await dates();
    expect(offered.length).toBeGreaterThan(0);
    // Monday to Friday of the two weeks from Tuesday 20 October, each a day his diary and route accept.
    expect(offered).toEqual([
      '2026-10-20',
      '2026-10-21',
      '2026-10-22',
      '2026-10-23',
      '2026-10-26',
      '2026-10-27',
      '2026-10-28',
      '2026-10-29',
      '2026-10-30',
    ]);
    await withBusiness(t.db, business, async (scope) => {
      await assignLead(
        scope,
        { jobId: business.jobId, contractorPartyId: business.parties.contractor, by: systemActor('test') },
        at,
      );
      await setAllocationSetting(scope, 'allocation.strategy', 'as_built', systemActor('test'));
    });
  });

  // Intent: HAO-1822 part 3, "switched off, merging it changes nothing": as built, `propose_slots` offers
  // what it offered before the one placer. The expected slots were read from the code before the placer.
  it('proposes the same slots as before the placer while as_built, assigned or not', async () => {
    const at = new Date('2026-10-20T10:00:00Z');
    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, business.caseFileId));
    if (!stored) throw new Error('missing seed case');
    const leadCase = {
      caseId: stored.file.id,
      jobId: business.jobId,
      state: 'quoted',
      thread: [],
      channel: 'whatsapp',
      window: { open: true },
      identity: { proven: true },
      workingHours: true,
      brief: { category: null, fields: {}, questions: [] },
      questionsAsked: 0,
      callOffered: false,
      prefersText: false,
      spokeToPerson: false,
      quote: null,
      repliesToday: 0,
      humanHoldsThread: false,
    } as LeadCase;
    const ports = leadAgentFor(t.db, business, () => at).ports(stored.file, leadCase);
    const slots = async () => {
      const seen: Record<string, unknown> = {};
      for (const within of ['this_week', 'next_week', 'two_weeks'] as const)
        seen[within] = await ports.proposeSlots!({ jobId: business.jobId, within });
      return seen;
    };
    await withBusiness(t.db, business, async (scope) => {
      for (let dayOfWeek = 1; dayOfWeek <= 5; dayOfWeek++)
        await setStandingDay(
          scope,
          {
            partyId: business.parties.contractor,
            dayOfWeek,
            startTime: '09:00',
            endTime: '18:00',
            isActive: true,
            by: systemActor('test'),
          },
          new Date(at.getTime() - 120_000),
        );
      await setAllocationSetting(scope, 'allocation.strategy', 'as_built', systemActor('test'));
    });
    const assigned = await slots();
    await withBusiness(t.db, business, (scope) =>
      releaseLead(scope, business.jobId, systemActor('test'), at, 'reassigned'),
    );
    const unassigned = await slots();
    await withBusiness(t.db, business, (scope) =>
      assignLead(
        scope,
        { jobId: business.jobId, contractorPartyId: business.parties.contractor, by: systemActor('test') },
        at,
      ),
    );
    expect(JSON.parse(JSON.stringify({ assigned, unassigned }))).toEqual(EXPECTED_AS_BUILT_SLOTS);
  });

  it('opens one separate case on a retried side intent and keeps the current case', async () => {
    const phone = mobile();
    const client = scriptedLead(['Is it a mixer tap?']);
    await writesIn(phone, 'My tap drips. NG9 2AB');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    const id = await openCaseOf(phone);
    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, id));
    if (!stored) throw new Error('missing case');
    const lead = leadAgentFor(t.db, business, now);
    const turn = stored.file.turns.find((t) => t.direction === 'inbound')!;
    await lead.openCase!(stored.file, turn, 'Repair a separate garden gate');
    await lead.openCase!(stored.file, turn, 'Repair a separate garden gate');
    const cases = await withBusiness(t.db, business, (scope) => openCaseFilesOf(scope, stored.partyId));
    expect(cases).toHaveLength(2);
    expect(cases.find((c) => c.file.id === id)?.jobId).toBe(stored.jobId);
    expect(cases.find((c) => c.file.id !== id)?.file.job.type).toBe('Repair a separate garden gate');
    expect(new Set(cases.map((c) => c.jobId)).size).toBe(2);
  });

  it('counts a call offered on another case of the conversation, so the call is offered once', async () => {
    const phone = mobile();
    const client = new FakeModelClient({
      router: callRepliesRead({ 'My tap drips. NG9 2AB. Can you give me a ring?': 'now' }, readsEveryTurn),
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? final
          : {
              tools: [
                { name: 'offer_call', input: { when: 'now' } },
                { name: 'send_message', input: { text: 'Thanks. Fancy a quick call?', template: null } },
              ],
            },
    });
    await writesIn(phone, 'My tap drips. NG9 2AB. Can you give me a ring?');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    expect(wiresTo(phone).at(-1)?.body).toMatch(/Fancy a quick call\?/);
    const firstId = await openCaseOf(phone);
    const first = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, firstId));
    const lead = leadAgentFor(t.db, business, now);
    later(1_000);
    await lead.openCase!(
      first!.file,
      first!.file.turns.find((turn) => turn.direction === 'inbound')!,
      'Repair the garden gate',
    );
    const secondId = await openCaseOf(phone);
    expect(secondId).not.toBe(firstId);
    const second = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, secondId));
    const read = leadCaseOf(second!.file, second!.file.turns.at(-1)!, second!.file.parties[0]!, {
      now: now(),
      jobId: second!.jobId,
    });
    // The new case's own record has no offer on it; the conversation's does.
    expect(read.callOffered).toBe(false);
    const enriched = await lead.enrich!(second!.file, read);
    expect(enriched.callOffered).toBe(true);
    const ctx: LeadToolContext = {
      leadCase: enriched,
      config: stateConfigMap().get('chat_scoping')!,
      ports: { knowledge: () => [] },
      effects: [],
      state: { reply: null, slots: [], quotePence: [], quoteLink: null },
      now: now(),
    };
    expect((await runLeadTool('offer_call', { when: 'now' }, ['offer_call'], ctx)).refused).toMatch(
      /already been offered in this conversation/,
    );
  });
});

describe('no daily reply cap (the captain, 26 Oct 2026)', () => {
  it('answers every genuine message of a long day, across cases, with no hold for Ben', async () => {
    const phone = mobile();
    const client = scriptedLead(Array.from({ length: 12 }, () => 'Thanks.'));
    const deps = worker(client);
    for (let i = 0; i < 10; i++) {
      await writesIn(phone, `Tap detail ${i}: it drips from the spout when it is turned off`);
      later(QUIET_MS);
      await workDeskQueue(t.db, business, deps);
    }
    expect(wiresTo(phone)).toHaveLength(10);
    const id = await openCaseOf(phone);
    const file = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, id));
    expect(file!.file.held.some((h) => h.reason.startsWith('runaway guard:'))).toBe(false);
  });
});

describe('a nudge falling due', () => {
  it('defers working-hours nudges before dispatch and when generation crosses closing', async () => {
    const phone = mobile();
    let closeDuringGeneration = false;
    const client = new FakeModelClient({
      router: readsEveryTurn,
      lead: ({ messages }) => {
        if (messages?.at(-1)?.role === 'tool_results') return final;
        if (closeDuringGeneration) clock = Date.parse('2026-10-22T22:00:00Z');
        return { tools: [{ name: 'send_message', input: { text: 'Thanks.', template: null } }] };
      },
    });
    clock = Date.parse('2026-10-22T16:00:00Z');
    const deps = worker(client);
    await writesIn(phone, 'My tap drips');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, deps);
    const caseFileId = await openCaseOf(phone);
    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, caseFileId));
    const from = stored!.file.turns.findLast((t) => t.direction === 'outbound')!;
    const due = leadNudgeDue(t.db, business, () => deskFor(t.db, business, deps), now);
    const input = {
      businessId: business.businessId,
      caseFileId,
      fromTurnId: from.id,
      nudge: 1,
      workingHoursOnly: true,
    };
    clock = Date.parse('2026-10-22T22:00:00Z');
    const calls = client.calls.length;
    expect(await due(input)).toEqual({ deferUntil: Date.parse('2026-10-23T07:00:00Z') });
    expect(client.calls).toHaveLength(calls);
    clock = Date.parse('2026-10-22T16:00:10Z');
    closeDuringGeneration = true;
    expect(await due(input)).toEqual({ deferUntil: Date.parse('2026-10-23T07:00:00Z') });
    expect(wiresTo(phone)).toHaveLength(1);
    closeDuringGeneration = false;
    clock = Date.parse('2026-10-23T07:00:00Z');
    expect(await due(input)).toBe('sent');
    expect(wiresTo(phone)).toHaveLength(2);
  }, 120_000);
  // A review of the follow-ups: the desk answers every day, so its reminders count and go at weekends too.
  it('sends a working-hours nudge on a Saturday morning', async () => {
    const phone = mobile();
    const client = new FakeModelClient({
      router: readsEveryTurn,
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? final
          : { tools: [{ name: 'send_message', input: { text: 'Is it a mixer tap?', template: null } }] },
    });
    // The tests after this one read the clock as they found it: a Saturday changes what a call offer says.
    const was = clock;
    onTestFinished(() => {
      clock = was;
    });
    // Friday 23 October 2026, 4:52 PM in the UK.
    clock = Date.parse('2026-10-23T15:52:00Z');
    const deps = worker(client);
    await writesIn(phone, 'My tap drips');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, deps);
    const caseFileId = await openCaseOf(phone);
    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, caseFileId));
    const from = stored!.file.turns.findLast((t) => t.direction === 'outbound')!;
    const due = leadNudgeDue(t.db, business, () => deskFor(t.db, business, deps), now);
    // Saturday, 8:52 AM in the UK.
    clock = Date.parse('2026-10-24T07:52:00Z');
    expect(
      await due({
        businessId: business.businessId,
        caseFileId,
        fromTurnId: from.id,
        nudge: 1,
        workingHoursOnly: true,
      }),
    ).toBe('sent');
    expect(wiresTo(phone)).toHaveLength(2);
  }, 120_000);
  it('does not send when the customer replies while the nudge model is running', async () => {
    const phone = mobile();
    const client = new FakeModelClient({
      router: readsEveryTurn,
      lead: async ({ messages, user }) => {
        if (messages?.at(-1)?.role === 'tool_results') return final;
        const nudge = user.includes('trigger: no reply');
        if (nudge) await writesIn(phone, 'I have answered while the nudge was being written');
        return {
          tools: [
            {
              name: 'send_message',
              input: { text: nudge ? 'Just checking in.' : 'Is it a mixer tap?', template: null },
            },
          ],
        };
      },
    });
    const deps = worker(client);
    await writesIn(phone, 'My tap drips');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, deps);
    const caseFileId = await openCaseOf(phone);
    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, caseFileId));
    const from = stored!.file.turns.findLast((t) => t.direction === 'outbound')!;
    later(4 * 60 * 60 * 1000);
    const due = leadNudgeDue(t.db, business, () => deskFor(t.db, business, deps), now);
    expect(
      await due({
        businessId: business.businessId,
        caseFileId,
        fromTurnId: from.id,
        nudge: 1,
        workingHoursOnly: false,
      }),
    ).toBe('skipped');
    expect(wiresTo(phone)).toHaveLength(1);
  });
  // The production error sweep: a nudge fell due on a conversation erased since it was scheduled, ran
  // the nudge turn on the erased record and failed reading its job's stage by the erased job id.
  it('is skipped on a conversation erased since it was scheduled, and leaves the erased record as it is', async () => {
    const phone = mobile();
    const client = new FakeModelClient({
      router: readsEveryTurn,
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? final
          : { tools: [{ name: 'send_message', input: { text: 'Is it a mixer tap?', template: null } }] },
    });
    const deps = worker(client);
    await writesIn(phone, 'My tap drips');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, deps);
    const caseFileId = await openCaseOf(phone);
    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, caseFileId));
    const from = stored!.file.turns.findLast((t) => t.direction === 'outbound')!;
    expect(
      await eraseParty(
        t.db,
        business,
        {
          partyId: stored!.partyId,
          verifiedBy: 'call_back',
          by: partyActor(business.parties.operator),
          now: now(),
        },
        { files: { delete: async () => {} } },
      ),
    ).toMatchObject({ outcome: 'erased' });
    const erased = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, caseFileId));
    const calls = client.calls.length;
    const due = leadNudgeDue(t.db, business, () => deskFor(t.db, business, deps), now);
    expect(
      await due({
        businessId: business.businessId,
        caseFileId,
        fromTurnId: from.id,
        nudge: 1,
        workingHoursOnly: false,
      }),
    ).toBe('skipped');
    expect(client.calls).toHaveLength(calls);
    expect(wiresTo(phone)).toHaveLength(1);
    const after = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, caseFileId));
    expect(after!.revision).toBe(erased!.revision);
  });
  it('runs the lead agent’s nudge turn when nobody has written since, and is skipped once they have', async () => {
    const phone = mobile();
    const client = new FakeModelClient({
      router: readsEveryTurn,
      lead: ({ messages }) => {
        if (messages?.at(-1)?.role === 'tool_results') return final;
        const nudge = /this is a nudge/.test(messages?.[0]?.role === 'user' ? messages[0].text : '');
        return {
          tools: [
            {
              name: 'send_message',
              input: { text: nudge ? 'Just checking in on the tap.' : 'Is it a mixer tap?', template: null },
            },
          ],
        };
      },
    });
    const schedules: LeadNudgesInput[] = [];
    const cancel = vi.fn(async () => {});
    const leadNudges: LeadNudges = {
      start: async (input) => {
        schedules.push(input);
        return {} as Awaited<ReturnType<LeadNudges['start']>>;
      },
      cancel,
      handle: () => {
        throw new Error('unused handle');
      },
    };
    const deps = { ...worker(client), leadNudges };
    await writesIn(phone, 'My kitchen tap drips. NG9 2AB');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, deps);
    const caseFileId = await openCaseOf(phone);
    const [reply] = await t.admin<{ id: string }>(
      `select id from turns where conversation_id = (select conversation_id from case_files where id = $1)
         and direction = 'outbound' order by created_at desc limit 1`,
      [caseFileId],
    );
    expect(
      schedules
        .filter((schedule) => schedule.caseFileId === caseFileId)
        .map((schedule) => schedule.fromTurnId),
    ).toEqual([reply!.id]);
    const due = leadNudgeDue(t.db, business, () => deskFor(t.db, business, deps), now);
    later(4 * 60 * 60 * 1000);
    expect(
      await due({
        businessId: business.businessId,
        caseFileId,
        fromTurnId: reply!.id,
        nudge: 1,
        workingHoursOnly: false,
      }),
    ).toBe('sent');
    expect(wiresTo(phone).map((m) => m.body)).toEqual(['Is it a mixer tap?', 'Just checking in on the tap.']);

    expect(
      await due({
        businessId: business.businessId,
        caseFileId,
        fromTurnId: reply!.id,
        nudge: 1,
        workingHoursOnly: false,
      }),
    ).toBe('sent');
    expect(wiresTo(phone)).toHaveLength(2);
    later(1_000);
    expect(
      await due({
        businessId: business.businessId,
        caseFileId,
        fromTurnId: reply!.id,
        nudge: 2,
        workingHoursOnly: false,
      }),
    ).toBe('sent');
    expect(wiresTo(phone)).toHaveLength(3);

    const persisted = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, caseFileId));
    const latest = persisted!.file.turns.filter((turn) => turn.direction === 'outbound').at(-1)!;
    expect(latest.id).not.toBe(reply!.id);
    expect(latest.nudgeFromTurnId).toBe(reply!.id);
    await writesIn(phone, 'Yes a mixer');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, deps);
    expect(cancel).toHaveBeenCalledWith(business.businessId, caseFileId, reply!.id, 'reply');
    expect(cancel.mock.calls.some((call) => (call as unknown[])[2] === latest.id)).toBe(false);
    const sentBeforeLaterNudge = wiresTo(phone).length;
    expect(
      await due({
        businessId: business.businessId,
        caseFileId,
        fromTurnId: reply!.id,
        nudge: 2,
        workingHoursOnly: false,
      }),
    ).toBe('skipped');
    expect(wiresTo(phone)).toHaveLength(sentBeforeLaterNudge);
  });
});

/** The job as paying leaves it: accepted, with its handyman holding it. */
async function paidAndHeld(jobId: string, contractorPartyId: string) {
  await withBusiness(t.db, business, async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id,
      businessId: scope.businessId,
      jobId,
      contractorPartyId,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: systemActor('test'),
      subjectId: id,
      payload: { jobId, contractorPartyId, role: 'lead' },
      idempotencyKey: `test:assignment.made:${id}`,
      jobId,
    });
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'accepted' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: systemActor('test'),
      subjectId: jobId,
      payload: { from: 'enquiry', to: 'accepted' },
      idempotencyKey: `test:stage:${jobId}:accepted`,
      jobId,
    });
  });
}

async function openCaseOf(phone: string): Promise<string> {
  const [row] = await t.admin<{ id: string }>(
    `select cf.id from case_files cf
       join party_identifiers pi on pi.party_id = cf.party_id and pi.business_id = cf.business_id
      where pi.value = $1 order by cf.opened_at desc limit 1`,
    [phone],
  );
  if (!row) throw new Error(`no case for ${phone}`);
  return row.id;
}

/**
 * A quote she has not paid for, on a job of its own: the seeded job is paid, and once she has paid
 * the desk states what her invoice holds, not the quote's figures. `heldBy` is the handyman whose
 * diary the job is in, as the seeded job is in the seeded handyman's.
 */
async function unpaidQuoteOf(isolated: TestDatabase, seeded: SeededBusiness, heldBy?: string) {
  const jobId = await addTestJob(isolated.db, seeded, {
    customerPartyId: seeded.parties.customer,
    skills: ['plumbing'],
    postcode: 'NG1 1AA',
    location: null,
  });
  const quote = await withBusiness(isolated.db, seeded, async (scope) => {
    if (heldBy) {
      const id = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: heldBy,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: systemActor('test'),
        subjectId: id,
        payload: { jobId, contractorPartyId: heldBy, role: 'lead' },
        idempotencyKey: `test:assignment.made:${id}`,
        jobId,
      });
    }
    await priceTestJob(scope, jobId);
    return loadQuoteForJob(scope, jobId);
  });
  if (!quote?.current) throw new Error('the job was not priced');
  return { jobId, quoteId: quote.quoteId, quoteVersionId: quote.current.id };
}

it('reads only the last approved and sent figures when a draft replaces it mid-turn', async () => {
  const isolated = await createTestDatabase();
  try {
    const seeded = (await seedTestBusinesses(isolated.db)).first;
    const unpaid = await unpaidQuoteOf(isolated, seeded, seeded.parties.contractor);
    const held = await withBusiness(isolated.db, seeded, (scope) => loadCaseFile(scope, seeded.caseFileId));
    if (!held) throw new Error('missing case');
    const c: LeadCase = {
      caseId: held.file.id,
      jobId: unpaid.jobId,
      state: 'quoted',
      thread: [],
      channel: 'whatsapp',
      window: { open: true },
      identity: { proven: true },
      workingHours: true,
      brief: { category: null, fields: {}, questions: [] },
      questionsAsked: 0,
      callOffered: false,
      prefersText: false,
      spokeToPerson: false,
      quote: { ref: unpaid.quoteId, status: 'sent' },
      repliesToday: 0,
      humanHoldsThread: false,
    };
    await withBusiness(isolated.db, seeded, async (scope) => {
      const [job] = await scope.tx
        .select()
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, unpaid.jobId)));
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'quoted' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, unpaid.jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: systemActor('test'),
        subjectId: unpaid.jobId,
        payload: { from: job!.stage, to: 'quoted' },
        idempotencyKey: 'test:quote-question-stage',
        jobId: unpaid.jobId,
      });
      expect(await leadOwnsQuote(scope, unpaid.jobId)).toBe(false);
    });
    const ports = leadAgentFor(isolated.db, seeded, now).ports(held.file, c);
    expect(await ports.readQuote!(unpaid.quoteId)).toBeNull();
    const approved = await approveOrEditQuote(isolated.db, seeded, {
      versionId: unpaid.quoteVersionId,
      byPartyId: seeded.parties.operator,
    });
    expect(approved.status).toBe('approved');
    expect(await ports.readQuote!(unpaid.quoteId)).toBeNull();
    expect(
      await deliverApprovedQuote(isolated.db, seeded, {
        jobId: unpaid.jobId,
        quoteId: unpaid.quoteId,
        versionId: approved.versionId,
        providers: createFakeProviders(),
        publicSiteOrigin: 'https://quotes.example.invalid',
        now: now(),
      }),
    ).toBe(true);
    expect(await withBusiness(isolated.db, seeded, (scope) => leadOwnsQuote(scope, unpaid.jobId))).toBe(true);
    await withBusiness(isolated.db, seeded, async (scope) => {
      for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek++)
        await setStandingDay(
          scope,
          {
            partyId: seeded.parties.contractor,
            dayOfWeek,
            startTime: '09:00',
            endTime: '18:00',
            isActive: false,
            by: systemActor('test'),
          },
          now(),
        );
    });
    expect((await ports.readQuote!(unpaid.quoteId))?.picker).toBe('no_days');
    await withBusiness(isolated.db, seeded, (scope) =>
      setTypedDay(
        scope,
        {
          partyId: seeded.parties.contractor,
          day: addDays(ukDay(now()), 17),
          isAvailable: true,
          startTime: '09:00',
          endTime: '18:00',
          by: systemActor('test'),
        },
        now(),
      ),
    );
    expect((await ports.readQuote!(unpaid.quoteId))?.picker).toBeUndefined();
    const sent = await ports.readQuote!(unpaid.quoteId);
    expect(sent).not.toBeNull();
    const ctx: LeadToolContext = {
      leadCase: c,
      config: stateConfigMap().get('quoted')!,
      ports,
      state: { reply: null, slots: [], quotePence: [], quoteLink: null },
      effects: [],
      now: now(),
    };
    await withBusiness(isolated.db, seeded, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ scopeVersion: 2 })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, unpaid.jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: systemActor('test'),
        subjectId: unpaid.jobId,
        payload: { scopeVersion: 2 },
        idempotencyKey: 'test:replacement-scope',
        jobId: unpaid.jobId,
      });
      await priceTestJob(scope, unpaid.jobId, 180);
    });
    const draft = await withBusiness(isolated.db, seeded, (scope) => loadQuoteForJob(scope, unpaid.jobId));
    expect(draft?.current?.status).toBe('draft');
    expect(await withBusiness(isolated.db, seeded, (scope) => leadOwnsQuote(scope, unpaid.jobId))).toBe(true);
    expect(draft?.current?.totalPence).not.toBe(sent!.totalPence);
    const read = await runLeadTool('read_quote', { quote_ref: null }, ctx.config.tools, ctx);
    expect(read.refused).toBeUndefined();
    // The figures are the sent version's; a lapsed price lock adds only its note. Who priced it is
    // handed over only to a customer who asks, and nobody here has.
    const figures = { ...sent! };
    delete figures.pricedBy;
    expect(read.result).toMatchObject(figures);
    const text = (read.result as { paymentSentence: string }).paymentSentence;
    expect(
      (await runLeadTool('send_message', { text, template: null }, ctx.config.tools, ctx)).refused,
    ).toBeUndefined();
    expect(ctx.state.reply?.text).toBe(text);
    expect(ctx.state.quotePence).not.toContain(draft!.current!.totalPence);
  } finally {
    await isolated.close();
  }
});

it('reads the live refreshed quote and sends its spent refresh to Ben after expiry', async () => {
  const isolated = await createTestDatabase();
  try {
    const seeded = (await seedTestBusinesses(isolated.db)).first;
    const unpaid = await unpaidQuoteOf(isolated, seeded);
    const held = await withBusiness(isolated.db, seeded, (scope) => loadCaseFile(scope, seeded.caseFileId));
    if (!held) throw new Error('missing case');
    const c: LeadCase = {
      caseId: held.file.id,
      jobId: unpaid.jobId,
      state: 'quoted',
      thread: [],
      channel: 'whatsapp',
      window: { open: true },
      identity: { proven: true },
      workingHours: true,
      brief: { category: null, fields: {}, questions: [] },
      questionsAsked: 0,
      callOffered: false,
      prefersText: false,
      spokeToPerson: false,
      quote: { ref: unpaid.quoteId, status: 'sent' },
      repliesToday: 0,
      humanHoldsThread: false,
    };

    let visibleAt = now();
    const ports = leadAgentFor(isolated.db, seeded, () => visibleAt).ports(held.file, c);
    const approved = await approveOrEditQuote(isolated.db, seeded, {
      versionId: unpaid.quoteVersionId,
      byPartyId: seeded.parties.operator,
    });
    if (approved.status !== 'approved') throw new Error('quote was not approved');
    expect(
      await deliverApprovedQuote(isolated.db, seeded, {
        jobId: unpaid.jobId,
        quoteId: unpaid.quoteId,
        versionId: approved.versionId,
        providers: createFakeProviders(),
        publicSiteOrigin: 'https://quotes.example.invalid',
        now: visibleAt,
      }),
    ).toBe(true);
    const ctx: LeadToolContext = {
      leadCase: c,
      config: stateConfigMap().get('quoted')!,
      ports,
      state: { reply: null, slots: [], quotePence: [], quoteLink: null },
      effects: [],
      now: visibleAt,
    };
    const firstLock = await withBusiness(isolated.db, seeded, async (scope) =>
      recordQuoteOpened(scope, (await loadQuoteVersion(scope, approved.versionId))!, visibleAt),
    );
    if (!firstLock.lockedUntil) throw new Error('missing price lock');
    visibleAt = new Date(firstLock.lockedUntil.getTime() + 1);
    const replacement = await reissueQuote(
      isolated.db,
      seeded,
      {
        versionId: approved.versionId,
        by: systemActor('test'),
      },
      visibleAt,
    );
    const live = await runLeadTool('read_quote', { quote_ref: null }, ctx.config.tools, ctx);
    expect(live.result).toMatchObject({ totalPence: replacement.totalPence });
    expect((live.result as { expired?: unknown }).expired).toBeUndefined();
    expect((live.result as { note?: string }).note ?? '').not.toMatch(/fresh quote|refresh/);
    const replacementLock = await withBusiness(isolated.db, seeded, async (scope) =>
      recordQuoteOpened(scope, (await loadQuoteVersion(scope, replacement.versionId))!, visibleAt),
    );
    if (!replacementLock.lockedUntil) throw new Error('missing replacement lock');
    visibleAt = new Date(replacementLock.lockedUntil.getTime() + 1);
    const expired = await runLeadTool('read_quote', { quote_ref: null }, ctx.config.tools, ctx);
    expect(expired.result).toMatchObject({ expired: { canRefresh: false } });
    expect((expired.result as { note: string }).note).toMatch(/flag it for Ben to reissue/);
  } finally {
    await isolated.close();
  }
});

describe('the captain’s bench transcript (22 Oct 2026): short bubbles, each its own WhatsApp', () => {
  const answersWith = (text: string, offer = false) =>
    new FakeModelClient({
      router: readsEveryTurn,
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? final
          : {
              tools: [
                ...(offer ? [{ name: 'offer_call', input: { when: 'now' } }] : []),
                { name: 'send_message', input: { text, template: null } },
              ],
            },
    });

  async function bench(customerSays: string, client: FakeModelClient) {
    const phone = mobile();
    const paced = providers.messaging.paced.length;
    await writesIn(phone, customerSays);
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    const sent = wiresTo(phone);
    // One turn on the conversation, its bubbles kept as paragraphs.
    const [turn] = await t.admin<{ body: string }>(
      `select t.body from turns t
         join party_identifiers pi on pi.id = t.party_identifier_id and pi.business_id = t.business_id
        where pi.value = $1 and t.direction = 'outbound'`,
      [phone],
    );
    return { sent, paced: providers.messaging.paced.length - paced, turn: turn! };
  }

  it.each([
    // One question a reply (the live sweep, 26 Oct 2026); the bench's second question waits.
    [
      'written as bubbles',
      'No worries, we can sort both of those.\n\nThe TV and the doorbell can go in the one visit.\n\nHave you got the bracket and the doorbell already?',
      [
        'No worries, we can sort both of those.',
        'The TV and the doorbell can go in the one visit.',
        'Have you got the bracket and the doorbell already?',
      ],
    ],
    [
      'crammed into one paragraph',
      'No worries, we can sort both of those. The TV and the doorbell can go in the one visit. Have you got the bracket and the doorbell already?',
      [
        'No worries, we can sort both of those. The TV and the doorbell can go in the one visit.',
        'Have you got the bracket and the doorbell already?',
      ],
    ],
  ])(
    'sends a reply %s as at most three WhatsApp messages, with no call or photo ask on the first reply',
    async (_, text, bubbles) => {
      const { sent, paced, turn } = await bench(
        'I need a tv putting on a wall and a ring doorbell fitting',
        answersWith(text),
      );
      expect(sent.map((m) => m.body)).toEqual(bubbles);
      expect(sent.length).toBeLessThanOrEqual(3);
      expect(sent.every((m) => m.channel === 'whatsapp' && !m.body.includes('\n\n'))).toBe(true);
      // Spaced like a person typing.
      expect(paced).toBe(bubbles.length - 1);
      expect(turn.body).toBe(bubbles.join('\n\n'));
    },
  );

  it('refuses a call offer on the first reply the customer did not ask for, so none goes', async () => {
    const { sent } = await bench(
      'I need a tv putting on a wall and a ring doorbell fitting',
      answersWith('No worries, we can sort both of those. Fancy a quick call?', true),
    );
    expect(sent.map((m) => m.body).join(' ')).not.toMatch(/call|ring you/i);
  });

  it('offers the call a customer asked for in a bubble of its own, last, when Ben cannot be rung now', async () => {
    const text = 'I need a tv putting on a wall. Can you give me a ring?';
    const client = new FakeModelClient({
      router: callRepliesRead({ [text]: 'now' }, readsEveryTurn),
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? final
          : {
              tools: [
                { name: 'offer_call', input: { when: 'now' } },
                {
                  name: 'send_message',
                  input: { text: 'No worries, we can sort that. Fancy a quick call?', template: null },
                },
              ],
            },
    });
    const { sent } = await bench(text, client);
    expect(sent.map((m) => m.body)).toEqual(['No worries, we can sort that.', 'Fancy a quick call?']);
  });
});

// The approved plan for quotes to send themselves (December 2026): a job nobody fits is promised no
// price until somebody does.
it('coverage is false while no handyman fits the job, and true once one does', async () => {
  const skill = `coverage-${randomUUID()}`;
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: [skill],
    location: TEST_CENTRE,
  });
  const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, business.caseFileId));
  if (!stored) throw new Error('missing case');
  const c: LeadCase = {
    caseId: stored.file.id,
    jobId,
    state: 'chat_scoping',
    thread: [],
    channel: 'whatsapp',
    window: { open: true },
    identity: { proven: true },
    workingHours: true,
    brief: { category: null, fields: {}, questions: [] },
    questionsAsked: 0,
    callOffered: false,
    prefersText: false,
    spokeToPerson: false,
    quote: null,
    repliesToday: 0,
    humanHoldsThread: false,
  };
  const coverage = leadAgentFor(t.db, business, now).ports(stored.file, c).coverage!;
  expect(await coverage()).toBe(false);
  const handyman = await addTestHandyman(t.db, business, { skills: [skill], base: TEST_CENTRE, now: now() });
  await withBusiness(t.db, business, (scope) =>
    vetHandyman(
      scope,
      { partyId: handyman, approved: true, insuredUntil: '2027-10-01', by: systemActor('test') },
      now(),
    ),
  );
  expect(await coverage()).toBe(true);
});

// Piece 3 of the approved landlord plan: a sorted issue needs no handyman, and a fix that came back
// "reopens as a repair". What the lead's port does with the tool's effects, over the database.
describe('what the lead keeps on a tenant’s home (the port behind record_home_issue)', () => {
  const by = systemActor('test');
  async function aTenantChat(line: string) {
    // The seeded case's customer is made the tenant, so the port finds them as the case's owner.
    const [identity] = await t.admin<{ value: string }>(
      'select value from party_identifiers where party_id = $1 limit 1',
      [business.parties.customer],
    );
    const phone = identity!.value;
    const home = await withBusiness(t.db, business, async (scope) => {
      const writing = { by, createdFrom: 'staff' as const };
      const landlord = await addLandlord(scope, {
        ...writing,
        name: 'Robin Example',
        phone: mobile(),
        kind: 'landlord',
      });
      const placed = await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: `${line} Test Road, Beeston, NG9 2AB`,
        tenants: [{ name: 'Sam Example', phone }],
      });
      const tenant = await partyForTypedPhone(scope, { ...writing, name: 'Sam Example', phone });
      return { propertyId: placed.propertyId, tenantPartyId: tenant.partyId };
    });
    expect(home.tenantPartyId).toBe(business.parties.customer);
    const stored = await withBusiness(
      t.db,
      business,
      async (scope) => (await loadCaseFile(scope, business.caseFileId))!,
    );
    const { jobId } = await withBusiness(t.db, business, (scope) =>
      openEnquiryJob(scope, { customerPartyId: home.tenantPartyId, by }),
    );
    const c = leadCaseOf(
      stored.file,
      stored.file.turns.find((turn) => turn.direction === 'inbound')!,
      stored.file.parties[0]!,
      {
        now: now(),
        jobId,
      },
    );
    return { ...home, jobId, ports: leadAgentFor(t.db, business, now).ports(stored.file, c) };
  }
  const issues = (propertyId: string) =>
    t.admin<{ id: string; kind: string; status: string; title: string }>(
      'select id, kind, status, title from home_issues where property_id = $1 order by title',
      [propertyId],
    );
  const stageOf = async (jobId: string) =>
    (await t.admin<{ stage: string }>('select stage from jobs where id = $1', [jobId]))[0]!.stage;

  it('closes the chat’s unpriced job for a sorted issue only when it was the one thing raised', async () => {
    const alone = await aTenantChat('31');
    await alone.ports.recordHomeIssue!({
      issue: 'sorted',
      title: 'Dripping tap',
      propertyId: alone.propertyId,
      alone: true,
    });
    expect(await issues(alone.propertyId)).toMatchObject([{ kind: 'sorted', status: 'sorted' }]);
    expect(await stageOf(alone.jobId)).toBe('cancelled');

    const shared = await aTenantChat('33');
    await shared.ports.recordHomeIssue!({
      issue: 'sorted',
      title: 'Dripping tap',
      propertyId: shared.propertyId,
    });
    expect(await issues(shared.propertyId)).toHaveLength(1);
    expect(await stageOf(shared.jobId)).toBe('enquiry');
  });

  it('reopens the named earlier issue on the chat’s job, beside a new sorted one on that job', async () => {
    const chat = await aTenantChat('35');
    const earlier = await withBusiness(t.db, business, (scope) =>
      recordHomeIssue(scope, {
        tenantPartyId: chat.tenantPartyId,
        propertyId: chat.propertyId,
        kind: 'sorted',
        title: 'Door sticks',
        jobId: null,
        by,
      }),
    );
    // One chat: a fix that worked is kept on its job, and an earlier one that came back reopens.
    await chat.ports.recordHomeIssue!({
      issue: 'sorted',
      title: 'Dripping tap',
      propertyId: chat.propertyId,
    });
    await chat.ports.recordHomeIssue!({
      issue: 'returned',
      title: 'Door sticks',
      propertyId: chat.propertyId,
      issueId: earlier!.issueId,
    });
    expect(await issues(chat.propertyId)).toMatchObject([
      { title: 'Door sticks', status: 'reopened' },
      { title: 'Dripping tap', status: 'sorted' },
    ]);
    expect(await stageOf(chat.jobId)).toBe('enquiry');
    expect(
      (
        await t.admin<{ job: string }>(
          "select payload->>'jobId' as job from events where type = 'home_issue.repair_opened' and subject_id = $1",
          [earlier!.issueId],
        )
      ).map((row) => row.job),
    ).toEqual([chat.jobId]);
  });
});

const EXPECTED_AS_BUILT_SLOTS: unknown = {
  assigned: {
    this_week: [
      {
        date: '2026-10-20',
        reason: null,
      },
      {
        date: '2026-10-21',
        reason: null,
      },
      {
        date: '2026-10-22',
        reason: null,
      },
      {
        date: '2026-10-23',
        reason: null,
      },
    ],
    next_week: [
      {
        date: '2026-10-26',
        reason: null,
      },
      {
        date: '2026-10-27',
        reason: null,
      },
      {
        date: '2026-10-28',
        reason: null,
      },
      {
        date: '2026-10-29',
        reason: null,
      },
      {
        date: '2026-10-30',
        reason: null,
      },
    ],
    two_weeks: [
      {
        date: '2026-10-20',
        reason: null,
      },
      {
        date: '2026-10-21',
        reason: null,
      },
      {
        date: '2026-10-22',
        reason: null,
      },
      {
        date: '2026-10-23',
        reason: null,
      },
      {
        date: '2026-10-26',
        reason: null,
      },
      {
        date: '2026-10-27',
        reason: null,
      },
      {
        date: '2026-10-28',
        reason: null,
      },
      {
        date: '2026-10-29',
        reason: null,
      },
      {
        date: '2026-10-30',
        reason: null,
      },
    ],
  },
  unassigned: {
    this_week: [],
    next_week: [],
    two_weeks: [],
  },
};
