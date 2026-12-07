/**
 * An inbound call is routed by what was said before it is put on a job (PRD.md requirement 1;
 * WORK-PACKAGES.md WP2, from WP1's known gaps): the decision is recorded with its confidence, the
 * content picks between open cases, a call nothing places is held for Ben, and a new enquiry on the
 * phone is scoped beside another job's handyman (his control covers his job, not the customer).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { CASE_ROUTER_SYSTEM, COMMUNICATION_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, composerWrites, routerReading } from '@handy-os/agents/testing';
import {
  beginInboundCall,
  noteBridgeRecording,
  onOfficeAnswered,
  onInboundDialEnded,
  receiveMessage,
  recordCallRecording,
  setConversationControl,
  routeHeldTurn,
  readHeldTurn,
  whichJobHolds,
} from '@handy-os/comms';
import {
  createFakeProviders,
  createFakeTranscriber,
  officeRangUnanswered,
  setTestSetting,
} from '@handy-os/comms/testing';
import { exceptionKey, partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  createCaseFile,
  loadCaseFile,
  openEnquiryJob,
  SAFETY_LINES,
  resolveException,
  startDeskQuote,
  titleUntitledJob,
  type StoredCaseFile,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { priceTestJob } from '@handy-os/quoting/testing';
import { workDeskQueue } from './desk-worker';
import { PASS_LIMIT } from './desk-queue';
import { routeCallTurn } from './call-case-routing';
import { classifyBurst } from './case-routing';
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

function client(facts: { name: string; job: string; evidence: string }, read: Record<string, unknown> = {}) {
  return new FakeModelClient({
    router: (call) =>
      call.system === CASE_ROUTER_SYSTEM ? { ...caseReading(call.user), ...read } : routerReading(),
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
async function twoCases(assignTap = false, accepted = false, onlyTap = false) {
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
    for (const [i, label] of (onlyTap ? ['tap repair'] : ['tap repair', 'fence repair']).entries()) {
      const { jobId } = await openEnquiryJob(scope, { customerPartyId: inbound.partyId, by: actor });
      const opened = new Date(at.getTime() - (2 - i) * 60 * 60 * 1000);
      const { file } = openConversation(
        { personId: inbound.partyId, address: phone, text: label, at: opened.toISOString() },
        { now: () => opened, newId: () => randomUUID() },
      );
      if (i === 0) {
        file.turns[0]!.id = inbound.turnId;
        file.turns[0]!.handledBy = 'fixture';
      }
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
      const offerId = accepted ? randomUUID() : null;
      if (offerId) {
        await priceTestJob(scope, made[0]!.jobId!);
        await scope.tx.insert(schema.offers).values({
          id: offerId,
          businessId: scope.businessId,
          jobId: made[0]!.jobId!,
          contractorPartyId: business.parties.contractor,
          rank: 1,
          offeredAt: new Date(at.getTime() - 60_000),
          expiresAt: new Date(at.getTime() + 60_000),
          response: 'accepted',
          respondedAt: at,
        });
        await appendEvent(scope, {
          type: 'offer.made',
          actor,
          subjectId: offerId,
          payload: { jobId: made[0]!.jobId!, contractorPartyId: business.parties.contractor, rank: 1 },
          idempotencyKey: `test:${offerId}`,
        });
      }
      const id = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id,
        businessId: scope.businessId,
        jobId: made[0]!.jobId!,
        contractorPartyId: business.parties.contractor,
        role: 'lead',
        offerId,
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

async function assignFence(
  customer: Awaited<ReturnType<typeof twoCases>>,
  contractorPartyId = business.parties.contractor,
) {
  await withBusiness(t.db, business, async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id,
      businessId: scope.businessId,
      jobId: customer.fence.jobId!,
      contractorPartyId,
      role: 'lead',
      assignedAt: new Date(at.getTime() - 30 * 60_000),
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor,
      subjectId: id,
      payload: { jobId: customer.fence.jobId!, contractorPartyId, role: 'lead' },
      idempotencyKey: randomUUID(),
    });
    await setConversationControl(scope, {
      conversationId: customer.fence.conversationId,
      control: 'handyman',
      jobId: customer.fence.jobId!,
      by: actor,
      at,
    });
  });
}

const callCards = (bridgeId: string) =>
  t.admin<{ id: string; job_id: string | null }>(
    'select id, job_id from exceptions where public_key=$1 and resolved_at is null',
    [`call_on_handyman_job:${bridgeId}`],
  );

/**
 * They ring the business number, Ben answers, and the recording's transcript comes back.
 * `initialJobId` is the job the bridge names before anything is said: the one a handyman holds, or
 * their only one. A handyman who holds it would be rung, and nobody after him, so such a call is made
 * the call back the office gets after ringing them a moment before.
 */
async function rings(
  phone: string,
  transcript: string,
  beforeTranscript?: (turnId: string) => Promise<unknown>,
  initialJobId: string | null = null,
  missed = false,
  afterCompletion?: (bridgeId: string, turnId: string) => Promise<unknown>,
) {
  const callSid = `CA${randomUUID().replaceAll('-', '')}`;
  const deps = { publicBaseUrl: 'https://api.handy.example.invalid', providers, now };
  if (initialJobId) await officeRangUnanswered(t.db, business, phone, at);
  const twiml = await beginInboundCall(
    t.db,
    business,
    { callSid, from: phone, to: business.businessPhone },
    deps,
  );
  expect(twiml).toContain(BEN);
  expect(twiml).not.toContain(business.contractorPhone);
  const [bridge] = await t.admin<{ id: string; job_id: string | null; turn_id: string }>(
    'select id, job_id, turn_id from bridge_calls where business_id = $1 and parent_call_sid = $2',
    [business.businessId, callSid],
  );
  // Two open cases and nothing said yet: no job is guessed at the start of the call.
  expect(bridge!.job_id).toBe(initialJobId);
  await beforeTranscript?.(bridge!.turn_id);
  if (!missed) await onOfficeAnswered(t.db, business, bridge!.id, deps);
  await onInboundDialEnded(
    t.db,
    business,
    bridge!.id,
    'business',
    {
      dialStatus: missed ? 'no-answer' : 'completed',
      dialCallSid: null,
      durationSeconds: missed ? null : 60,
    },
    deps,
  );
  await afterCompletion?.(bridge!.id, bridge!.turn_id);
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

// Earlier tests route calls directly, leaving their queue work pending. Run every full batch so
// the call under test is reached even when those earlier turns fill the worker's bounded pass.
const work = async (model: FakeModelClient, clock: () => Date = now) => {
  const deps = { providers, now: clock, caseRouter: true, desk: { client: model } };
  const result = await workDeskQueue(t.db, business, deps);
  let count = result.turns.length;
  while (count === PASS_LIMIT) {
    const next = await workDeskQueue(t.db, business, deps);
    result.turns.push(...next.turns);
    count = next.turns.length;
  }
  return result;
};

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
    const [fence, tap] = await withBusiness(t.db, business, async (scope) => [
      await loadCaseFile(scope, customer.fence.file.id),
      await loadCaseFile(scope, customer.tap.file.id),
    ]);
    expect(fence!.file.turns.some((turn) => turn.channel === 'call')).toBe(true);
    expect(tap!.file.turns.some((turn) => turn.channel === 'call')).toBe(false);
  });

  // Intent (the approved desk quoting plan, "A quote for someone new"): someone Ben quotes before they
  // have been in touch is a customer of that job, so what they say on a call belongs to it.
  it('puts the first call from someone Ben started a quote for on that job, and opens no other', async () => {
    const phone = `+447700900${serial++}`;
    const jobId = await withBusiness(t.db, business, async (scope) => {
      const made = await startDeskQuote(scope, {
        request: { who: 'new', name: 'Wren Example', phone, postcode: 'NG5 1AA' },
        byPartyId: business.parties.operator,
      });
      if (made.outcome !== 'started') throw new Error(made.outcome);
      await titleUntitledJob(scope, { jobId: made.jobId, title: 'tap repair', by: actor, key: 'call' });
      return made.jobId;
    });
    const bridgeId = await rings(
      phone,
      '[Customer]: I am Wren. The postcode is NG9 2AB. It is about the tap repair you quoted.\n[Handyman]: Yes, we can do that in NG9 2AB.',
      undefined,
      jobId,
    );
    await work(client({ name: 'Wren', job: 'tap repair', evidence: 'tap repair' }));
    expect(await bridgeJob(bridgeId)).toBe(jobId);
    expect(
      await t.admin(
        'select j.id from jobs j join bridge_calls b on b.business_id = j.business_id and b.customer_party_id = j.customer_party_id where b.id = $1',
        [bridgeId],
      ),
    ).toEqual([{ id: jobId }]);
  });

  it('sends separate follow-ups for two answered calls inside fifteen minutes', async () => {
    const customer = await twoCases();
    const tap = await rings(
      customer.phone,
      '[Customer]: I am Sam. The postcode is NG9 2AB. It is about the tap repair.\n[Ben]: Yes, we can do that in NG9 2AB. Send over photos here.',
    );
    await work(client({ name: 'Sam', job: 'tap repair', evidence: 'tap repair' }));
    const sent = () =>
      providers.messaging.sent.filter(
        (message) => message.to === customer.phone || message.to === `whatsapp:${customer.phone}`,
      );
    expect(sent()).toHaveLength(1);
    expect(sent()[0]!.body).toContain('tap repair');
    const fence = await rings(
      customer.phone,
      '[Customer]: I am Sam. The postcode is NG9 2AB. It is about the fence repair.\n[Ben]: Yes, we can do that in NG9 2AB. Send over photos here.',
    );
    await work(client({ name: 'Sam', job: 'fence repair', evidence: 'fence repair' }));
    expect(sent()).toHaveLength(2);
    expect(sent()[1]!.body).toContain('fence repair');
    expect(tap).not.toBe(fence);
    const [tapFile, fenceFile] = await withBusiness(t.db, business, async (scope) => [
      await loadCaseFile(scope, customer.tap.file.id),
      await loadCaseFile(scope, customer.fence.file.id),
    ]);
    expect(tapFile!.file.stage).toBe('scoping');
    expect(fenceFile!.file.stage).toBe('scoping');
    expect(fenceFile!.file.sends).toHaveLength(1);
    await work(client({ name: 'Sam', job: 'fence repair', evidence: 'fence repair' }));
    expect(sent()).toHaveLength(2);
  });

  it('raises no card for a call about a job a handyman holds, after transcript routing (the founder’s decision of 18 Nov 2026)', async () => {
    // Customer picks: the handyman who holds the fence job takes its calls first, as any lead does.
    const customer = await twoCases();
    await assignFence(customer);
    const bridgeId = await rings(
      customer.phone,
      '[Customer]: It is about the fence repair.',
      undefined,
      customer.fence.jobId!,
    );
    expect(await callCards(bridgeId)).toHaveLength(0);
    await work(client({ name: 'Sam', job: 'fence repair', evidence: 'fence repair' }));
    expect(await callCards(bridgeId)).toHaveLength(0);
    await work(client({ name: 'Sam', job: 'fence repair', evidence: 'fence repair' }));
    expect(await callCards(bridgeId)).toHaveLength(0);
  });

  it('routes an escalated complaint to its settled job with no call card', async () => {
    // Customer picks: the handyman who holds the fence job takes its calls first, as any lead does.
    const customer = await twoCases();
    await assignFence(customer);
    const bridgeId = await rings(
      customer.phone,
      '[Customer]: I want to make a complaint about the fence repair.',
      undefined,
      customer.fence.jobId!,
    );
    expect(await callCards(bridgeId)).toHaveLength(0);
    const model = new FakeModelClient({
      router: (call) => ({
        ...caseReading(call.user),
        intent: 'complaint',
      }),
    });
    const [bridge] = await t.admin<{ turn_id: string }>('select turn_id from bridge_calls where id=$1', [
      bridgeId,
    ]);
    for (let i = 0; i < 2; i++) {
      expect(
        await withBusiness(t.db, business, (scope) =>
          routeCallTurn(scope, bridge!.turn_id, { client: model }, async () => 'known_customer', at),
        ),
      ).toMatchObject({ kind: 'held', ask: false });
      expect(await decisionOf(bridgeId)).toMatchObject({
        attachment: 'by_content',
        caseId: customer.fence.jobId,
        escalations: 'complaint',
      });
      expect(await callCards(bridgeId)).toHaveLength(0);
    }
  });

  // The founder's instruction of 23 Nov 2026: a card only while the system has no next step of its own.
  const routerCards = (bridgeId: string) =>
    t.admin<{ id: string }>(
      `select e.id from exceptions e join bridge_calls b on b.business_id = e.business_id
        where b.id = $1 and e.public_key = 'held:router_escalation:' || b.turn_id::text and e.resolved_at is null`,
      [bridgeId],
    );
  const turnOf = async (bridgeId: string) =>
    (await t.admin<{ turn_id: string }>('select turn_id from bridge_calls where id=$1', [bridgeId]))[0]!
      .turn_id;
  const complaintModel = () =>
    new FakeModelClient({ router: (call) => ({ ...caseReading(call.user), intent: 'complaint' }) });

  it('raises no router card for a complaint on a call the office answered: Ben heard it himself', async () => {
    const customer = await twoCases();
    const bridgeId = await rings(
      customer.phone,
      '[Customer]: I want to make a complaint about the fence repair.',
    );
    const turnId = await turnOf(bridgeId);
    for (let i = 0; i < 2; i++)
      expect(
        await withBusiness(t.db, business, (scope) =>
          routeCallTurn(scope, turnId, { client: complaintModel() }, async () => 'known_customer', at),
        ),
      ).toMatchObject({ kind: 'held', followUp: true });
    expect(await decisionOf(bridgeId)).toMatchObject({ escalations: 'complaint' });
    expect(await routerCards(bridgeId)).toHaveLength(0);
  });

  // Nero, 5 Dec: Ben answered a call the router escalated; the hold sent nothing and raised no card.
  const answeredCall = (read: Record<string, unknown>) =>
    client({ name: 'Sam', job: 'tap repair', evidence: 'tap repair' }, read);
  const tapCall =
    '[Customer]: I am Sam. The postcode is NG9 2AB. It is about the tap repair.\n[Ben]: Yes, we can do that in NG9 2AB. Send over photos here.';

  it('gives Ben one card, and sends nothing, for an answered complaint', async () => {
    const customer = await twoCases();
    const bridgeId = await rings(customer.phone, tapCall);
    const sent = () => providers.messaging.sent.filter((m) => m.to.includes(customer.phone));
    const model = answeredCall({ intent: 'complaint' });
    await work(model);
    await work(model);
    expect((await decisionOf(bridgeId))!.escalations).toBe('complaint');
    expect(sent()).toHaveLength(0);
    expect(await routerCards(bridgeId)).toHaveLength(1);
  });
  // The approved plan's router hand-off row: kept for complaint and legal calls; a safety call gets
  // the safety line, never a card for Ben.
  it('raises no router card for a safety call, answered or left on voicemail', async () => {
    const customer = await twoCases();
    const answeredBridge = await rings(
      customer.phone,
      '[Customer]: I can smell gas in the kitchen.\n[Ben]: Get everyone outside and ring the gas line, we will come after.',
    );
    await work(answeredCall({ danger: 'gas' }));
    await work(answeredCall({ danger: 'gas' }));
    expect((await decisionOf(answeredBridge))!.escalations).toContain('safety');
    expect(await routerCards(answeredBridge)).toHaveLength(0);
    const voicemailBridge = await rings(
      customer.phone,
      '[Customer]: I can smell gas in the kitchen.',
      undefined,
      null,
      true,
    );
    const turnId = await turnOf(voicemailBridge);
    const gas = new FakeModelClient({ router: (call) => ({ ...caseReading(call.user), danger: 'gas' }) });
    await withBusiness(t.db, business, (scope) =>
      routeCallTurn(scope, turnId, { client: gas }, async () => 'known_customer', at),
    );
    expect((await decisionOf(voicemailBridge))!.escalations).toContain('safety');
    expect(await routerCards(voicemailBridge)).toHaveLength(0);
  });

  // Ben's note keeps one line per wording, however often a call's turn is routed and retried.
  it('sends a placed gas call the safety line once and tells Ben so once', async () => {
    const customer = await twoCases(false, false, true);
    const bridgeId = await rings(
      customer.phone,
      '[Customer]: I am Sam. The postcode is NG9 2AB. I can smell gas at the tap repair.\n[Ben]: Yes, we can do that in NG9 2AB. Get outside first.',
      undefined,
      customer.tap.jobId!,
    );
    const sent = () => providers.messaging.sent.filter((m) => m.to.includes(customer.phone));
    await work(answeredCall({ danger: 'gas' }));
    await work(answeredCall({ danger: 'gas' }));
    expect(sent().map((m) => m.body)).toEqual([SAFETY_LINES.gas]);
    expect(await routerCards(bridgeId)).toHaveLength(0);
    const notes = await t.admin<{ value: string }>(
      `select f->>'value' as value from case_files c, jsonb_array_elements(c.record->'facts') f
        where c.business_id = $1 and f->>'key' = 'ben_notified:lead_flag'
          and f->'source'->>'turnId' = $2`,
      [business.businessId, await turnOf(bridgeId)],
    );
    expect(notes.map((n) => n.value).sort()).toEqual([
      'emergency (gas) on a call: the safety line went to the customer',
      'emergency (gas): reported on a call',
    ]);
  });

  // Ben's note must not say a line went when the gate refused it (here the call bridge's sender is off).
  it('tells Ben no message could reach a customer when the gate refuses the safety line', async () => {
    const customer = await twoCases(false, false, true);
    const bridgeId = await rings(
      customer.phone,
      '[Customer]: I am Sam. The postcode is NG9 2AB. I can smell gas at the tap repair.\n[Ben]: Yes, we can do that in NG9 2AB. Get outside first.',
      undefined,
      customer.tap.jobId!,
    );
    await withBusiness(t.db, business, (scope) =>
      writeSetting(scope, { key: 'comms.senders.system.call_bridge.enabled', value: false, by: actor }),
    );
    onTestFinished(async () => {
      await withBusiness(t.db, business, (scope) =>
        writeSetting(scope, { key: 'comms.senders.system.call_bridge.enabled', value: true, by: actor }),
      );
    });
    await work(answeredCall({ danger: 'gas' }));
    const notes = await t.admin<{ value: string }>(
      `select f->>'value' as value from case_files c, jsonb_array_elements(c.record->'facts') f
        where c.business_id = $1 and f->>'key' = 'ben_notified:lead_flag' and f->'source'->>'turnId' = $2`,
      [business.businessId, await turnOf(bridgeId)],
    );
    expect(notes.map((n) => n.value)).toContain(
      'emergency (gas) on a call: no message could reach the customer, ring them',
    );
    expect(notes.map((n) => n.value)).not.toContain(
      'emergency (gas) on a call: the safety line went to the customer',
    );
  });

  it('gives a gas voicemail that is also a complaint both the card and the safety line', async () => {
    const customer = await twoCases();
    const bridgeId = await rings(
      customer.phone,
      '[Customer]: I can smell gas in the kitchen and I want to complain.',
      undefined,
      null,
      true,
    );
    await work(answeredCall({ danger: 'gas', intent: 'complaint' }));
    const bodies = providers.messaging.sent.filter((m) => m.to.includes(customer.phone)).map((m) => m.body);
    expect(bodies.some((body) => body.includes(SAFETY_LINES.gas))).toBe(true);
    expect(await routerCards(bridgeId)).toHaveLength(1);
  });

  // The call opens no chat window: with the customer's last WhatsApp over a day old, nothing reaches
  // them, and Ben's note says so.
  it('tells Ben no message could reach a gas caller whose chat window is shut', async () => {
    const customer = await twoCases();
    const bridgeId = await rings(
      customer.phone,
      '[Customer]: I can smell gas in the kitchen.',
      undefined,
      null,
      true,
    );
    await work(answeredCall({ danger: 'gas' }), () => new Date(at.getTime() + 3 * 24 * 60 * 60 * 1000));
    const notes = await t.admin<{ value: string }>(
      `select f->>'value' as value from case_files c, jsonb_array_elements(c.record->'facts') f
        where c.business_id = $1 and f->>'key' = 'ben_notified:lead_flag' and f->'source'->>'turnId' = $2`,
      [business.businessId, await turnOf(bridgeId)],
    );
    expect(notes.map((n) => n.value)).toContain(
      'emergency (gas) on a call: no message could reach the customer, ring them',
    );
    expect(await routerCards(bridgeId)).toHaveLength(0);
  });

  // The approved plan's router hand-off row: a safety call gets the safety line, here with the
  // question of which job it was about.
  it('sends a gas voicemail that fits no one job the safety line with the which-job question', async () => {
    const customer = await twoCases();
    await rings(customer.phone, '[Customer]: I can smell gas in the kitchen.', undefined, null, true);
    await work(answeredCall({ danger: 'gas' }));
    const bodies = providers.messaging.sent.filter((m) => m.to.includes(customer.phone)).map((m) => m.body);
    expect(bodies.some((body) => body.includes(SAFETY_LINES.gas))).toBe(true);
    expect(bodies.some((body) => /which/i.test(body))).toBe(true);
  });

  // Ben heard this call and it fits no one job, so the post-call step never runs: the note is the only word.
  it('gives an answered gas call one note for Ben and sends the customer nothing generic', async () => {
    const customer = await twoCases();
    const bridgeId = await rings(
      customer.phone,
      '[Customer]: I can smell gas in the kitchen.\n[Ben]: Get everyone outside and ring the gas line, we will come after.',
    );
    const sent = () => providers.messaging.sent.filter((m) => m.to.includes(customer.phone));
    await work(answeredCall({ danger: 'gas' }));
    await work(answeredCall({ danger: 'gas' }));
    expect(sent()).toHaveLength(0);
    expect(await routerCards(bridgeId)).toHaveLength(0);
    const flags = await t.admin<{ id: string }>(
      `select e.id from exceptions e join bridge_calls b on b.business_id = e.business_id
        where b.id = $1 and e.reason = 'lead_flag' and e.public_key like '%' || b.turn_id::text and e.resolved_at is null`,
      [bridgeId],
    );
    expect(flags).toHaveLength(1);
  });

  it('raises the router card for a complaint left on voicemail, once', async () => {
    const customer = await twoCases();
    const bridgeId = await rings(
      customer.phone,
      '[Customer]: I want to make a complaint about the fence repair.',
      undefined,
      null,
      true,
    );
    const turnId = await turnOf(bridgeId);
    for (let i = 0; i < 2; i++)
      expect(
        await withBusiness(t.db, business, (scope) =>
          routeCallTurn(scope, turnId, { client: complaintModel() }, async () => 'known_customer', at),
        ),
      ).toMatchObject({ kind: 'held' });
    expect(await routerCards(bridgeId)).toHaveLength(1);
  });

  it('raises no router card for a call read below the confidence floor: the which-job hold is its one card', async () => {
    const customer = await twoCases();
    const bridgeId = await rings(customer.phone, '[Customer]: I am ringing about the job, I think.');
    const turnId = await turnOf(bridgeId);
    const unsure = new FakeModelClient({
      router: (call) => ({ ...caseReading(call.user), confidence: 0.2 }),
    });
    for (let i = 0; i < 2; i++)
      expect(
        await withBusiness(t.db, business, (scope) =>
          routeCallTurn(scope, turnId, { client: unsure }, async () => 'known_customer', at),
        ),
      ).toMatchObject({
        kind: 'held',
        jobIds: expect.arrayContaining([customer.tap.jobId, customer.fence.jobId]),
      });
    expect(await decisionOf(bridgeId)).toMatchObject({
      attachment: 'ambiguous',
      escalations: 'low_confidence',
    });
    expect(await withBusiness(t.db, business, (scope) => whichJobHolds(scope))).not.toHaveLength(0);
    expect(await routerCards(bridgeId)).toHaveLength(0);
  });

  it.each([
    ['supplier_or_spam', false],
    ['recruitment', false],
    ['handyman_ops', false],
    ['supplier_or_spam', true],
  ] as const)(
    'raises no call card when a recorded %s decision has no case, prefiltered=%s',
    async (intent, prefiltered) => {
      const customer = await twoCases(true, true);
      const words = '[Customer]: I am calling about other business.';
      const bridgeId = await rings(customer.phone, words, undefined, customer.tap.jobId!);
      expect(await callCards(bridgeId)).toHaveLength(0);
      const [bridge] = await t.admin<{ turn_id: string }>('select turn_id from bridge_calls where id=$1', [
        bridgeId,
      ]);
      const model = new FakeModelClient({
        router: () => ({
          intent,
          case_id: null,
          urgency: 'none',
          confidence: 0.99,
          entities: { job: null, location: null, when: null },
        }),
      });
      await withBusiness(t.db, business, async (scope) => {
        expect(
          await classifyBurst(
            scope,
            {
              channel: 'call',
              text: words,
              mediaCount: 0,
              contact: { known: true, kind: prefiltered ? 'supplier' : 'customer' },
              openCases: [],
              at,
            },
            bridge!.turn_id,
            { client: model },
            at,
          ),
        ).toMatchObject({ attachment: 'none', prefiltered });
      });
      for (let i = 0; i < 2; i++) {
        expect(
          await withBusiness(t.db, business, (scope) =>
            routeCallTurn(scope, bridge!.turn_id, { client: model }, async () => 'known_customer', at),
          ),
        ).toEqual({ kind: 'skipped' });
        expect(await callCards(bridgeId)).toHaveLength(0);
      }
    },
  );

  it('raises no call card for a non-customer contact', async () => {
    const customer = await twoCases(true, true);
    const bridgeId = await rings(
      customer.phone,
      '[Customer]: Calling about other business.',
      undefined,
      customer.tap.jobId!,
    );
    expect(await callCards(bridgeId)).toHaveLength(0);
    const [bridge] = await t.admin<{ turn_id: string }>('select turn_id from bridge_calls where id=$1', [
      bridgeId,
    ]);
    const model = new FakeModelClient({
      router: () => {
        throw new Error('non-customer reached model');
      },
    });
    expect(
      await withBusiness(t.db, business, (scope) =>
        routeCallTurn(scope, bridge!.turn_id, { client: model }, async () => 'contractor', at),
      ),
    ).toEqual({ kind: 'skipped' });
    expect(await callCards(bridgeId)).toHaveLength(0);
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
        routeHeldTurn(scope, {
          turnId: bridge!.turn_id,
          jobId: customer.fence.jobId!,
          by: partyActor(business.parties.operator),
        }),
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

  it('raises no handyman call card when Ben selects an ambiguous call’s job (the founder’s decision of 18 Nov 2026)', async () => {
    // Her two jobs are held by different handymen, so the call is ambiguous and goes to Ben.
    const customer = await twoCases(true);
    await assignFence(customer, business.parties.vatContractor);
    const bridgeId = await rings(customer.phone, '[Customer]: Just ringing about the job.');
    const model = client({ name: 'Sam', job: 'the job', evidence: 'about the job' });
    await work(model);
    expect(await callCards(bridgeId)).toHaveLength(0);
    const [bridge] = await t.admin<{ turn_id: string }>('select turn_id from bridge_calls where id=$1', [
      bridgeId,
    ]);
    await withBusiness(t.db, business, (scope) =>
      routeHeldTurn(scope, {
        turnId: bridge!.turn_id,
        jobId: customer.fence.jobId!,
        by: partyActor(business.parties.operator),
      }),
    );
    for (let i = 0; i < 2; i++)
      await withBusiness(t.db, business, (scope) =>
        routeCallTurn(scope, bridge!.turn_id, { client: model }, async () => 'known_customer', at),
      );
    expect(await callCards(bridgeId)).toHaveLength(0);
  });

  it.each(['supplier_or_spam', 'recruitment', 'handyman_ops'] as const)(
    'never scopes a filtered %s call',
    async (intent) => {
      const customer = await twoCases();
      const model = new FakeModelClient({
        router: (call) =>
          call.system === COMMUNICATION_SYSTEM
            ? { communication: { kind: 'none', confidence: 1 } }
            : {
                intent,
                case_id: null,
                urgency: 'none',
                confidence: 0.99,
                entities: { job: null, location: null, when: null },
              },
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

  it('unassigns an ambiguous call’s provisional job until Ben explicitly selects it', async () => {
    const customer = await twoCases(true, true);
    const bridgeId = await rings(
      customer.phone,
      '[Customer]: Just ringing about the job.',
      undefined,
      customer.tap.jobId!,
    );
    const model = client({ name: 'Sam', job: 'the job', evidence: 'about the job' });
    await work(model);
    const [bridge] = await t.admin<{ turn_id: string }>('select turn_id from bridge_calls where id=$1', [
      bridgeId,
    ]);
    expect(await bridgeJob(bridgeId)).toBeNull();
    const [turn] = await t.admin<{ job_id: string | null }>('select job_id from turns where id=$1', [
      bridge!.turn_id,
    ]);
    expect(turn!.job_id).toBeNull();
    expect(await withBusiness(t.db, business, whichJobHolds)).toContainEqual(
      expect.objectContaining({ turnId: bridge!.turn_id }),
    );
    expect(
      await withBusiness(t.db, business, (scope) => readHeldTurn(scope, bridge!.turn_id)),
    ).not.toBeNull();
    await work(model);
    expect(await bridgeJob(bridgeId)).toBeNull();
    expect(
      await withBusiness(t.db, business, (scope) =>
        routeHeldTurn(scope, {
          turnId: bridge!.turn_id,
          jobId: customer.tap.jobId!,
          by: partyActor(business.parties.operator),
        }),
      ),
    ).toBe('routed');
    expect(
      await withBusiness(t.db, business, (scope) =>
        routeCallTurn(scope, bridge!.turn_id, { client: model }, async () => 'known_customer', at),
      ),
    ).toMatchObject({ kind: 'case', jobId: customer.tap.jobId });
    expect(await bridgeJob(bridgeId)).toBe(customer.tap.jobId);
  });

  it('creates one arrival-timed callback task for a returning customer’s new voicemail enquiry', async () => {
    await setTestSetting(t.db, business, 'call.task_on_new_lead', true, at);
    onTestFinished(() => setTestSetting(t.db, business, 'call.task_on_new_lead', false, at));
    const customer = await twoCases(true, true, true);
    const bridgeId = await rings(
      customer.phone,
      '[Customer]: I am Sam. The postcode is NG9 2AB. Separately, I need three shelves put up.',
      undefined,
      customer.tap.jobId!,
      true,
    );
    const callbackCards = () =>
      t.admin<{ id: string }>(
        'select id from exceptions where business_id=$1 and public_key=$2 and resolved_at is null',
        [business.businessId, `call_back_now:${bridgeId}`],
      );
    // Texted first: "Call back now." waits two working hours for a reply.
    expect(await callbackCards()).toHaveLength(0);
    const model = client({ name: 'Sam', job: 'three shelves put up', evidence: 'three shelves put up' });
    await work(model);
    expect(await decisionOf(bridgeId)).toMatchObject({ attachment: 'new' });
    const [bridge] = await t.admin<{ turn_id: string; conversation_id: string }>(
      'select turn_id, conversation_id from bridge_calls where id=$1',
      [bridgeId],
    );
    const tasks = () =>
      t.admin<{ context: unknown }>(
        "select context from exceptions where business_id=$1 and conversation_id=$2 and reason='call_task' and resolved_at is null",
        [business.businessId, bridge!.conversation_id],
      );
    expect(await callbackCards()).toHaveLength(0);
    expect(await tasks()).toEqual([
      expect.objectContaining({
        context: {
          callTask: expect.objectContaining({
            firstTurnId: bridge!.turn_id,
            dueAt: '2026-10-13T10:15:00.000Z',
          }),
        },
      }),
    ]);
    await withBusiness(t.db, business, (scope) =>
      routeCallTurn(
        scope,
        bridge!.turn_id,
        { client: model },
        async () => 'known_customer',
        new Date(at.getTime() + 5 * 60_000),
      ),
    );
    expect(await tasks()).toHaveLength(1);
    expect(await bridgeJob(bridgeId)).not.toBe(customer.tap.jobId);
    await withBusiness(t.db, business, (scope) =>
      resolveException(scope, {
        key: exceptionKey.callTask(bridge!.conversation_id),
        resolution: 'cleared',
        by: partyActor(business.parties.operator),
        at: new Date(at.getTime() + 6 * 60_000),
      }),
    );
    const before = await t.admin(
      'select id, context, resolved_at from exceptions where business_id=$1 and conversation_id=$2 and reason=$3 order by id',
      [business.businessId, bridge!.conversation_id, 'call_task'],
    );
    await withBusiness(t.db, business, (scope) =>
      routeCallTurn(
        scope,
        bridge!.turn_id,
        { client: model },
        async () => 'known_customer',
        new Date(at.getTime() + 10 * 60_000),
      ),
    );
    await handleCallTurn(t.db, business, bridge!.turn_id, { client: model, providers, now });
    expect(await tasks()).toEqual([]);
    expect(
      await t.admin(
        'select id, context, resolved_at from exceptions where business_id=$1 and conversation_id=$2 and reason=$3 order by id',
        [business.businessId, bridge!.conversation_id, 'call_task'],
      ),
    ).toEqual(before);
  });

  it('scopes a new enquiry made on the phone while a handyman holds another of their jobs', async () => {
    // Her two jobs are held by different handymen, so the call is Ben's to answer.
    const customer = await twoCases(true);
    await assignFence(customer, business.parties.vatContractor);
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

// A gate hinge at business premises was asked about garden access past the house, after a call that
// said where it was (the captain, 6 Dec 2026: "Was the business context avaiable for the llm when
// this message was created?").
describe('what was said on an answered call is on the conversation the desk answers next', () => {
  const premisesCall =
    '[Customer]: I am Sam. The hinge on the gate at our business premises has snapped, in the yard at the back of the unit. The postcode is NG9 2AB.\n[Ben]: Yes, we can do that in NG9 2AB. Send over photos here.';
  const later = new Date(at.getTime() + 4 * 60 * 60 * 1000);

  it.each([
    ['a call about a new job', {}],
    ['a call about a new job the router reads as a complaint', { intent: 'complaint' }],
  ] as const)('puts %s before the message that follows it', async (_label, read) => {
    const phone = `+447700900${serial++}`;
    const cases: string[] = [];
    const model = new FakeModelClient({
      router: (call) =>
        call.system === CASE_ROUTER_SYSTEM
          ? { ...caseReading(call.user), intent: 'new_enquiry', case_id: null, ...read }
          : call.system === COMMUNICATION_SYSTEM
            ? { communication: { kind: 'none', confidence: 1 } }
            : routerReading(),
      specialist: (call) =>
        call.system.includes('completed call with Ben')
          ? {
              facts: { name: 'Sam', postcode: 'NG9 2AB', job: 'gate hinge repair', fit: 'clear' },
              evidence: {
                name: 'I am Sam.',
                postcode: 'The postcode is NG9 2AB.',
                job: 'The hinge on the gate',
              },
              fitEvidence: 'Yes, we can do that in NG9 2AB.',
            }
          : {},
      composer: () => composerWrites('Thanks.'),
      lead: ({ messages }) => {
        const opening = messages?.[0];
        if (opening?.role === 'user') cases.push(opening.text);
        return messages?.at(-1)?.role === 'tool_results'
          ? { final: { rationale: 'thanked them', outcome: 'replied', declined: false } }
          : { tools: [{ name: 'send_message', input: { text: 'Thanks Sam, got them.', template: null } }] };
      },
    });
    await rings(phone, premisesCall);
    await work(model);
    await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${phone}`,
        to: `whatsapp:${business.businessPhone}`,
        body: 'Here are the photos of the gate',
        providerMessageId: randomUUID(),
      },
      { now: () => later },
    );
    await workDeskQueue(t.db, business, {
      providers,
      now: () => new Date(later.getTime() + 60_000),
      caseRouter: true,
      leadAgent: true,
      desk: { client: model },
    });
    const first = cases[0] ?? '';
    const thread = first.slice(first.indexOf('The thread'));
    expect(thread).toMatch(/^1\. call: .*our business premises/m);
    expect(thread).toMatch(/^\d+\. customer: "Here are the photos of the gate"$/m);
  });
});
