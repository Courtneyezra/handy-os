/**
 * An inbound call is routed by what was said before it is put on a job (PRD.md requirement 1;
 * WORK-PACKAGES.md WP2, from WP1's known gaps): the decision is recorded with its confidence, the
 * content picks between open cases, a call nothing places is held for Ben, and a new enquiry on the
 * phone is scoped beside another job's handyman (his control covers his job, not the customer).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, composerWrites, routerReading } from '@handy-os/agents/testing';
import {
  beginInboundCall,
  noteBridgeRecording,
  onInboundDialEnded,
  receiveMessage,
  recordCallRecording,
  setConversationControl,
  routeHeldTurn,
} from '@handy-os/comms';
import { createFakeProviders, createFakeTranscriber, setTestSetting } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createCaseFile, loadCaseFile, openEnquiryJob, type StoredCaseFile } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { workDeskQueue } from './desk-worker';
import { routeCallTurn } from './call-case-routing';
import { handleCallTurn } from './post-call';

let t: TestDatabase;
let business: SeededBusiness;
const actor = systemActor('test');
const at = new Date('2026-10-13T10:00:00Z'); // A Tuesday morning, in working hours.
const now = () => at;
const providers = createFakeProviders();
const BEN = '+441632960811';
let serial = 860;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await setTestSetting(t.db, business, 'call.ben_e164', BEN, at);
}, 120_000);
afterAll(() => t.close());

/** The case router reads the call: a job named by its words, or a new one, or nothing. */
function caseReading(user: string) {
  const [listed, said = ''] = user.split('\nMessage:\n');
  const refs = [...listed!.matchAll(/^- (case:[^:\s]+): ([^,]+),/gm)].map((m) => ({
    ref: m[1]!,
    label: m[2]!,
  }));
  const named = refs.find((c) => said.toLowerCase().includes(c.label.split(' ')[0]!.toLowerCase()));
  const fresh = /\bshelves\b/i.test(said);
  return {
    intent: fresh ? 'new_enquiry' : named ? 'quote_followup' : 'unclear',
    case_id: fresh ? null : (named?.ref ?? null),
    urgency: 'none',
    confidence: 0.9,
    entities: { job: null, location: null, when: null },
  };
}

function client(facts: { name: string; job: string; evidence: string }) {
  return new FakeModelClient({
    router: (call) => (call.system === CASE_ROUTER_SYSTEM ? caseReading(call.user) : routerReading()),
    specialist: (call) =>
      call.system.includes('completed call with Ben')
        ? {
            facts: { name: facts.name, postcode: 'NG9 2AB', job: facts.job, fit: 'clear' },
            evidence: {
              name: `I am ${facts.name}.`,
              postcode: 'The postcode is NG9 2AB.',
              job: facts.evidence,
            },
            fitEvidence: 'Yes, we can do that in NG9 2AB.',
          }
        : {},
    composer: () => composerWrites('Thanks.'),
  });
}

/** A customer with a tap enquiry and a newer fence enquiry, each its own case on one conversation. */
async function twoCases(assignTap = false) {
  const phone = `+447700900${serial++}`;
  const inbound = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'Hello',
      providerMessageId: randomUUID(),
    },
    { now: () => new Date(at.getTime() - 60 * 60 * 1000) },
  );
  if (inbound.outcome !== 'recorded') throw new Error(inbound.outcome);
  const files = await withBusiness(t.db, business, async (scope) => {
    const made: StoredCaseFile[] = [];
    for (const [i, label] of ['tap repair', 'fence repair'].entries()) {
      const { jobId } = await openEnquiryJob(scope, { customerPartyId: inbound.partyId, by: actor });
      const opened = new Date(at.getTime() - (2 - i) * 60 * 60 * 1000);
      const { file } = openConversation(
        { personId: inbound.partyId, address: phone, text: label, at: opened.toISOString() },
        { now: () => opened, newId: () => randomUUID() },
      );
      file.job.type = label;
      made.push(
        await createCaseFile(scope, {
          file,
          conversationId: inbound.conversationId,
          partyId: inbound.partyId,
          jobId,
          by: actor,
        }),
      );
    }
    if (assignTap) {
      const id = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id,
        businessId: scope.businessId,
        jobId: made[0]!.jobId!,
        contractorPartyId: business.parties.contractor,
        role: 'lead',
        assignedAt: new Date(at.getTime() - 30 * 60 * 1000),
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor,
        subjectId: id,
        payload: { jobId: made[0]!.jobId!, contractorPartyId: business.parties.contractor, role: 'lead' },
        idempotencyKey: randomUUID(),
      });
      await setConversationControl(scope, {
        conversationId: inbound.conversationId,
        control: 'handyman',
        by: actor,
        at: new Date(at.getTime() - 20 * 60 * 1000),
        jobId: made[0]!.jobId!,
      });
    }
    return made;
  });
  return { phone, partyId: inbound.partyId, tap: files[0]!, fence: files[1]! };
}

/** They ring the business number, Ben answers, and the recording's transcript comes back. */
async function rings(
  phone: string,
  transcript: string,
  beforeTranscript?: (turnId: string) => Promise<unknown>,
) {
  const callSid = `CA${randomUUID().replaceAll('-', '')}`;
  const deps = { publicBaseUrl: 'https://api.handy.example.invalid', providers, now };
  const twiml = await beginInboundCall(
    t.db,
    business,
    { callSid, from: phone, to: business.businessPhone },
    deps,
  );
  expect(twiml).toContain(BEN);
  const [bridge] = await t.admin<{ id: string; job_id: string | null; turn_id: string }>(
    'select id, job_id, turn_id from bridge_calls where business_id = $1 and parent_call_sid = $2',
    [business.businessId, callSid],
  );
  // Two open cases and nothing said yet: no job is guessed at the start of the call.
  expect(bridge!.job_id).toBeNull();
  await beforeTranscript?.(bridge!.turn_id);
  await onInboundDialEnded(
    t.db,
    business,
    bridge!.id,
    'business',
    { dialStatus: 'completed', dialCallSid: null, durationSeconds: 60 },
    deps,
  );
  await recordCallRecording(t.db, business, {
    providerCallId: callSid,
    recordingId: `RE${randomUUID().replaceAll('-', '')}`,
  });
  await noteBridgeRecording(t.db, business, callSid, {
    ...deps,
    transcriber: createFakeTranscriber(transcript),
  });
  return bridge!.id;
}

const work = (model: FakeModelClient) =>
  workDeskQueue(t.db, business, { providers, now, caseRouter: true, desk: { client: model } });

async function decisionOf(bridgeId: string) {
  const [row] = await t.admin<{ payload: { arguments: Record<string, unknown> } }>(
    `select e.payload from events e join bridge_calls b on b.business_id = e.business_id and e.idempotency_key = 'agent.decided:router:' || b.turn_id::text
      where b.id = $1`,
    [bridgeId],
  );
  return row?.payload.arguments ?? null;
}

const bridgeJob = async (bridgeId: string) =>
  (await t.admin<{ job_id: string | null }>('select job_id from bridge_calls where id = $1', [bridgeId]))[0]!
    .job_id;

describe('an inbound call goes through the case router before it is put on a job', () => {
  it('puts the call on the case its words name, with the decision and its confidence on the record', async () => {
    const customer = await twoCases();
    const bridgeId = await rings(
      customer.phone,
      '[Customer]: I am Sam. The postcode is NG9 2AB. It is about the fence repair, two panels are down.\n[Handyman]: Yes, we can do that in NG9 2AB.',
    );
    await work(client({ name: 'Sam', job: 'fence repair', evidence: 'fence repair' }));
    expect(await decisionOf(bridgeId)).toMatchObject({
      attachment: 'by_content',
      confidence: 0.9,
      caseId: customer.fence.jobId,
    });
    expect(await bridgeJob(bridgeId)).toBe(customer.fence.jobId);
    const [fence, tap] = await withBusiness(t.db, business, (scope) =>
      Promise.all([loadCaseFile(scope, customer.fence.file.id), loadCaseFile(scope, customer.tap.file.id)]),
    );
    expect(fence!.file.turns.some((turn) => turn.channel === 'call')).toBe(true);
    expect(tap!.file.turns.some((turn) => turn.channel === 'call')).toBe(false);
  });

  it('holds a call that nothing places for Ben, with the jobs it could be, and scopes nothing from it', async () => {
    const customer = await twoCases();
    const before = providers.messaging.sent.length;
    const bridgeId = await rings(
      customer.phone,
      '[Customer]: I am Sam. The postcode is NG9 2AB. Just ringing about the job.\n[Handyman]: Yes, we can do that in NG9 2AB.',
    );
    await work(client({ name: 'Sam', job: 'the job', evidence: 'about the job' }));
    expect(await decisionOf(bridgeId)).toMatchObject({ attachment: 'ambiguous' });
    const [held] = await t.admin<{ payload: { jobIds: string[] } }>(
      `select e.payload from events e join bridge_calls b on b.business_id = e.business_id and e.subject_id = b.turn_id
        where b.id = $1 and e.type = 'turn.held_for_job'`,
      [bridgeId],
    );
    expect(new Set(held!.payload.jobIds)).toEqual(new Set([customer.tap.jobId, customer.fence.jobId]));
    expect(await bridgeJob(bridgeId)).toBeNull();
    // No post-call scoping template went: only the router's own question, if anything.
    expect(
      providers.messaging.sent
        .slice(before)
        .filter((m) => m.to === customer.phone && m.body !== 'Which job is this about?'),
    ).toEqual([]);
  });

  it('honors Ben’s explicit job selection after an ambiguous call was held', async () => {
    const customer = await twoCases();
    const bridgeId = await rings(
      customer.phone,
      '[Customer]: I am Sam. The postcode is NG9 2AB. Just ringing about the job.\n[Handyman]: Yes, we can do that in NG9 2AB.',
    );
    const model = client({ name: 'Sam', job: 'the job', evidence: 'about the job' });
    await work(model);
    const [bridge] = await t.admin<{ turn_id: string }>('select turn_id from bridge_calls where id=$1', [
      bridgeId,
    ]);
    expect(
      await withBusiness(t.db, business, (scope) =>
        routeHeldTurn(scope, { turnId: bridge!.turn_id, jobId: customer.fence.jobId!, by: actor }),
      ),
    ).toBe('routed');
    expect(
      await withBusiness(t.db, business, (scope) =>
        routeCallTurn(scope, bridge!.turn_id, { client: model }, async () => 'known_customer', at),
      ),
    ).toMatchObject({ kind: 'case', jobId: customer.fence.jobId, fresh: false });
    await handleCallTurn(t.db, business, bridge!.turn_id, { client: model, providers, now });
    expect(await bridgeJob(bridgeId)).toBe(customer.fence.jobId);
    const held = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, customer.fence.file.id));
    expect(held!.file.turns.some((turn) => turn.id === bridge!.turn_id)).toBe(true);
  });

  it.each(['supplier_or_spam', 'recruitment', 'handyman_ops'] as const)(
    'never scopes a filtered %s call',
    async (intent) => {
      const customer = await twoCases();
      const model = new FakeModelClient({
        router: () => ({
          intent,
          case_id: null,
          urgency: 'none',
          confidence: 0.99,
          entities: { job: null, location: null, when: null },
        }),
        specialist: () => {
          throw new Error('filtered call reached specialist');
        },
      });
      const bridgeId = await rings(
        customer.phone,
        '[Customer]: I am calling about other business.',
        async (turnId) => {
          const early = await work(model);
          expect(early.turns).toContainEqual({ turnId, outcome: { outcome: 'skipped', reason: 'call' } });
        },
      );
      const result = await work(model);
      expect(result.turns.some((turn) => turn.outcome.outcome === 'failed')).toBe(false);
      expect(await bridgeJob(bridgeId)).toBeNull();
      expect(model.calls.filter((call) => call.role === 'specialist')).toHaveLength(0);
      const [count] = await t.admin<{ count: number }>(
        'select count(*)::int as count from jobs where business_id=$1 and customer_party_id=$2',
        [business.businessId, customer.partyId],
      );
      expect(count!.count).toBe(2);
    },
  );

  it('scopes a new enquiry made on the phone while a handyman holds another of their jobs', async () => {
    const customer = await twoCases(true);
    const bridgeId = await rings(
      customer.phone,
      '[Customer]: I am Sam. The postcode is NG9 2AB. Separately, I need three shelves put up in the lounge.\n[Handyman]: Yes, we can do that in NG9 2AB.',
    );
    await work(client({ name: 'Sam', job: 'three shelves put up', evidence: 'three shelves put up' }));
    expect(await decisionOf(bridgeId)).toMatchObject({ attachment: 'new' });
    const jobId = await bridgeJob(bridgeId);
    expect(jobId).not.toBeNull();
    expect([customer.tap.jobId, customer.fence.jobId]).not.toContain(jobId);
    // The approved post-call template went, and the new case is in scoping.
    const sent = providers.messaging.sent.filter((m) => m.to === customer.phone);
    expect(sent.at(-1)).toMatchObject({ channel: 'whatsapp' });
    const [file] = await t.admin<{ stage: string }>(
      `select record->>'stage' as stage from case_files where business_id = $1 and job_id = $2`,
      [business.businessId, jobId],
    );
    expect(file?.stage).toBe('scoping');
    const exceptions = await t.admin<{ reason: string }>(
      `select reason from exceptions where business_id = $1 and job_id = $2 and resolved_at is null`,
      [business.businessId, jobId],
    );
    expect(exceptions.map((e) => e.reason)).not.toContain('post_call_follow_up_waiting');
  });
});
