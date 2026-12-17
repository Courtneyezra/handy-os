import { customerInputSequence } from '@handy-os/comms';
/** Production call callbacks, durable queue and gate: the call-to-scoping handoff. */
import { eq, and } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CALL_CHANGE_SYSTEM, POST_CALL_FOLLOWUP_SYSTEM, modelLayer } from '@handy-os/agents';
import { FakeModelClient, composerWrites, routerReading, scopingReading } from '@handy-os/agents/testing';
import {
  beginInboundCall,
  closeCallCards,
  confirmBenCallFacts,
  noteBridgeRecording,
  onInboundDialEnded,
  onOfficeAnswered,
  readBenCalls,
  conversationControl,
  callFile,
  receiveMessage,
  sendMessage,
  deliveryReported,
  recordCallRecording,
  sendProposedReply,
} from '@handy-os/comms';
import { createFakeProviders, createFakeTranscriber } from '@handy-os/comms/testing';
import {
  APPROVED_TEMPLATES,
  POST_CALL_BENS_ASK_TEMPLATE,
  partyActor,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import {
  demoteAction,
  everAsked,
  factFor,
  isReady,
  listOpenExceptions,
  loadCaseFile,
  openCaseFileOf,
  resolveException,
  saveCaseFile,
  setStage,
  stateConfigFor,
  takeThread,
} from '@handy-os/desk';
import {
  addHome,
  addLandlord,
  confirmPartyName,
  handRepairToLandlord,
  recordOptOut,
} from '@handy-os/identity';
import { assignLead } from '@handy-os/orchestration';
import { JOURNEY_MEDIA_DIR } from '@handy-os/evals';
import { createFakePaymentProvider, memoryObjectStore } from '@handy-os/money';
import {
  approveForPicks,
  approveOrEditQuote,
  loadQuoteForJob,
  quoteLinkStandingOf,
  retryApprovedQuoteLink,
} from '@handy-os/quoting';
import { draftTestQuote, priceTestJob } from '@handy-os/quoting/testing';
import { greetingName, handleCallTurn, jobPhrase, jobTitle, TRANSCRIPT_WAIT_MS } from './post-call';
import { deskFor, workDeskQueue } from './desk-worker';
import { DESK_PASS_LEASE_MS } from './desk-intake';
import type { LeadNudges, LeadNudgesInput } from './dbos/lead-nudges';
import { queueHandlers } from './handlers';
import { leadNudgeDue } from './lead-agent';
import { createWorker } from './queue';

let t: TestDatabase;
let seeded: SeededBusinesses;
const actor = systemActor('test');
const at = new Date('2026-10-09T10:00:00Z');
const now = () => at;
const providers = createFakeProviders();
const facts = { name: 'Alex', postcode: 'NG9 2AB', job: 'leaking kitchen tap', fit: 'clear' as const };
const transcript =
  '[Customer]: I am Alex. The postcode is NG9 2AB. I need help with a leaking kitchen tap.\n[Handyman]: Yes, we can take that tap job in NG9 2AB. Send over photos here.';
const reading = {
  facts,
  evidence: { name: 'I am Alex.', postcode: 'The postcode is NG9 2AB.', job: 'leaking kitchen tap' },
  fitEvidence: 'Yes, we can take that tap job in NG9 2AB.',
};
const client = () =>
  new FakeModelClient({
    router: () => routerReading({ turnKind: 'answer' }),
    specialist: (call) =>
      call.system.includes('completed call with Ben')
        ? reading
        : scopingReading({ facts: [], answeredSubjects: [] }),
    composer: () => composerWrites('Thanks. A photo of the tap would help if easy.'),
  });
let phoneIndex = 850;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await writeSetting(scope, { key: 'call.ben_e164', value: '+441632960811', by: actor });
  });
}, 120_000);
afterAll(() => t.close());
// One call at a time reaches the office (a second caller is told the line is busy), so a call a test
// leaves ringing or connected is ended before the next test rings.
afterEach(async () => {
  const open = await t.admin<{ id: string; status: string }>(
    `select id, status from bridge_calls
     where business_id = $1 and direction = 'inbound' and status in ('ringing_business', 'connected')`,
    [seeded.first.businessId],
  );
  for (const call of open)
    await onInboundDialEnded(
      t.db,
      seeded.first,
      call.id,
      'business',
      {
        dialStatus: call.status === 'connected' ? 'completed' : 'no-answer',
        dialCallSid: null,
        durationSeconds: null,
      },
      { publicBaseUrl: 'https://api.handy.example.invalid', providers, now },
    );
});
async function inbound(phone = `+447700900${phoneIndex++}`) {
  const callSid = `CA${randomUUID().replaceAll('-', '')}`;
  const deps = { publicBaseUrl: 'https://api.handy.example.invalid', providers, now };
  expect(
    await beginInboundCall(
      t.db,
      seeded.first,
      { callSid, from: phone, to: seeded.first.businessPhone },
      deps,
    ),
  ).toContain('+441632960811');
  const [bridge] = await t.admin<{ id: string; customer_party_id: string; conversation_id: string }>(
    'select id, customer_party_id, conversation_id from bridge_calls where business_id=$1 and parent_call_sid=$2',
    [seeded.first.businessId, callSid],
  );
  return { ...bridge!, phone, callSid, deps };
}
async function finish(
  call: Awaited<ReturnType<typeof inbound>>,
  text: string | null = transcript,
  durationSeconds = 60,
) {
  // The office takes the call by answering it.
  await onOfficeAnswered(t.db, seeded.first, call.id, call.deps);
  await onInboundDialEnded(
    t.db,
    seeded.first,
    call.id,
    'business',
    { dialStatus: 'completed', dialCallSid: null, durationSeconds },
    call.deps,
  );
  await recordCallRecording(t.db, seeded.first, {
    providerCallId: call.callSid,
    recordingId: `RE${randomUUID().replaceAll('-', '')}`,
  });
  await noteBridgeRecording(t.db, seeded.first, call.callSid, {
    ...call.deps,
    transcriber: createFakeTranscriber(text),
  });
}
const work = (model = client()) =>
  workDeskQueue(t.db, seeded.first, { providers, now, desk: { client: model } });
const file = (call: Awaited<ReturnType<typeof inbound>>) =>
  withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, call.customer_party_id));
const sent = (call: Awaited<ReturnType<typeof inbound>>) =>
  providers.messaging.sent.filter((s) => s.to === call.phone);
async function optOut(call: Awaited<ReturnType<typeof inbound>>) {
  const [identifier] = await t.admin<{ id: string }>(
    `select id from party_identifiers where business_id = $1 and party_id = $2 and kind = 'phone_e164'`,
    [seeded.first.businessId, call.customer_party_id],
  );
  await withBusiness(t.db, seeded.first, (scope) =>
    recordOptOut(scope, {
      identifierId: identifier!.id,
      partyId: call.customer_party_id,
      scope: 'all',
      by: actor,
    }),
  );
}

describe('Ben call handoff', () => {
  it('extracts voicemail facts and continues scoping without Ben confirming fit', async () => {
    const call = await inbound();
    await onInboundDialEnded(
      t.db,
      seeded.first,
      call.id,
      'business',
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
      call.deps,
    );
    await recordCallRecording(t.db, seeded.first, {
      providerCallId: call.callSid,
      recordingId: `RE${randomUUID().replaceAll('-', '')}`,
    });
    await noteBridgeRecording(t.db, seeded.first, call.callSid, {
      ...call.deps,
      transcriber: createFakeTranscriber(
        '[Customer]: I am Alex. The postcode is NG9 2AB. I need help with a leaking kitchen tap.',
      ),
    });
    await work(
      new FakeModelClient({
        specialist: () => ({ ...reading, facts: { ...facts, fit: 'uncertain' }, fitEvidence: '' }),
      }),
    );
    const held = await file(call);
    expect(held?.file.stage).toBe('scoping');
    expect(held?.file.job).toMatchObject({ type: facts.job, location: facts.postcode });
    expect(factFor(held!.file, 'job_type')?.source).not.toHaveProperty('callConfirmed');
    expect(
      (await withBusiness(t.db, seeded.first, listOpenExceptions)).some(
        (item) => item.key === `call_fit:${call.id}`,
      ),
    ).toBe(false);
  });

  it.each([
    ['success', false],
    ['failure', false],
    ['success', true],
    ['failure', true],
  ] as const)('fences expired call %s with replacement=%s', async (result, replace) => {
    await t.admin(
      "update event_outbox set status='delivered' where topic='desk.inbound' and status='pending'",
    );
    const call = await inbound();
    await finish(call);
    let clock = at;
    const clockNow = () => clock;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const model = new FakeModelClient({
      specialist: async () => {
        started();
        await paused;
        if (result === 'failure') throw new Error('late call reading failed');
        return reading;
      },
    });
    const old = workDeskQueue(t.db, seeded.first, { providers, now: clockNow, desk: { client: model } });
    await entered;
    clock = new Date(at.getTime() + DESK_PASS_LEASE_MS + 1);
    if (replace) {
      await workDeskQueue(t.db, seeded.first, { providers, now: clockNow, desk: { client: client() } });
      expect((await file(call))?.file.stage).toBe('scoping');
      expect(sent(call)).toHaveLength(1);
    } else {
      expect((await file(call))?.file.waits).toHaveLength(1);
      expect(sent(call)).toEqual([]);
    }
    const before = await file(call);
    const exceptions = await withBusiness(t.db, seeded.first, listOpenExceptions);
    const outbox = () =>
      t.admin(
        'select o.* from event_outbox o join events e on e.business_id=o.business_id and e.id=o.event_id join bridge_calls b on b.business_id=e.business_id and b.turn_id=e.subject_id where b.id=$1',
        [call.id],
      );
    const beforeQueue = await outbox();
    const beforeSends = [...sent(call)];
    resume();
    expect((await old).turns).toEqual([]);
    expect(await file(call)).toEqual(before);
    expect(await withBusiness(t.db, seeded.first, listOpenExceptions)).toEqual(exceptions);
    expect(await outbox()).toEqual(beforeQueue);
    expect(sent(call)).toEqual(beforeSends);
    if (!replace) {
      await workDeskQueue(t.db, seeded.first, { providers, now: clockNow, desk: { client: client() } });
      expect((await file(call))?.file.stage).toBe('scoping');
      expect(sent(call)).toHaveLength(1);
    }
  });
  it('polls active and unresolved calls without per-call reads for handled completed calls', async () => {
    const handled = await inbound();
    await finish(handled);
    await work();
    expect(sent(handled)).toHaveLength(1);
    expect((await file(handled))?.file.stage).toBe('scoping');
    await withBusiness(t.db, seeded.first, async (scope) => {
      const reads = vi.spyOn(scope.tx, 'select');
      try {
        expect((await readBenCalls(scope)).items).toEqual([]);
        expect(reads).toHaveBeenCalledTimes(2);
      } finally {
        reads.mockRestore();
      }
    });
    // One call at a time reaches the office: the unread one is over before the next rings.
    const unresolved = await inbound();
    await finish(unresolved, null);
    const active = await inbound();
    const items = (await withBusiness(t.db, seeded.first, readBenCalls)).items;
    expect(items.map((item) => item.bridgeId).sort()).toEqual([active.id, unresolved.id].sort());
    expect(items.find((item) => item.bridgeId === active.id)?.status).toBe('ringing_business');
    expect(items.find((item) => item.bridgeId === unresolved.id)?.status).toBe('completed');
    expect((await withBusiness(t.db, seeded.second, readBenCalls)).items).toEqual([]);
    await onInboundDialEnded(
      t.db,
      seeded.first,
      active.id,
      'business',
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
      active.deps,
    );
  });
  it('prefills the live call, consumes his confirmed facts once, acknowledges after fit, and scopes the next message without asking the same facts', async () => {
    const call = await inbound();
    expect(
      (await withBusiness(t.db, seeded.first, readBenCalls)).items.find((item) => item.bridgeId === call.id)
        ?.facts,
    ).toEqual({ name: '', postcode: '', job: '', fit: 'uncertain' });
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        confirmBenCallFacts(scope, call.id, facts, actor, now()),
      ),
    ).toEqual({ saved: true });
    await work();
    expect(sent(call)).toEqual([]);
    await finish(call);
    const model = client();
    const pass = await work(model);
    expect(pass.turns.some((turn) => turn.outcome.outcome === 'failed')).toBe(false);
    expect(sent(call)).toHaveLength(1);
    expect(sent(call)[0]?.body).toContain('Hi Alex, good to speak just now about your leaking kitchen tap');
    const held = await file(call);
    expect(held?.file.job).toMatchObject({ type: facts.job, location: facts.postcode });
    expect(isReady(held!.file)).toBe(true);
    expect(held?.file.stage).toBe('scoping');
    const [person] = await t.admin<{ display_name: string }>(
      'select display_name from parties where business_id=$1 and id=$2',
      [seeded.first.businessId, call.customer_party_id],
    );
    expect(person?.display_name).toBe('Alex');
    const [job] = await t.admin<{ property_id: string; title: string }>(
      'select jobs.property_id, objectives.title from jobs join objectives using (business_id) where jobs.business_id=$1 and jobs.id=$2 and objectives.id=jobs.objective_id',
      [seeded.first.businessId, held!.jobId],
    );
    expect(job?.property_id).toBeTruthy();
    expect(job?.title).toContain(facts.job);
    await noteBridgeRecording(t.db, seeded.first, call.callSid, {
      ...call.deps,
      transcriber: createFakeTranscriber(transcript),
    });
    await work(model);
    expect(sent(call)).toHaveLength(1);
    expect(sent(call)[0]).toMatchObject({
      channel: 'whatsapp',
      template: { id: APPROVED_TEMPLATES.post_call_followup_v1!.id },
    });
    expect(model.calls.filter((c) => c.role === 'specialist')).toHaveLength(0);
    const before = sent(call).length;
    await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'sms',
        from: call.phone,
        to: seeded.first.businessPhone,
        body: 'Here is the extra detail: it drips when closed.',
        providerMessageId: randomUUID(),
      },
      { now: () => new Date(at.getTime() - 10_000) },
    );
    await work(model);
    expect(
      sent(call)
        .slice(before)
        .map((s) => s.body)
        .join(' '),
    ).not.toMatch(/what.*(?:name|postcode)|which job|just to check/i);
    expect(factFor((await file(call))!.file, 'job_type')?.source).toMatchObject({
      kind: 'thread',
      callConfirmed: true,
    });
    expect((await withBusiness(t.db, seeded.second, readBenCalls)).items).toEqual([]);
  });
  it('reawakens a skipped ringing turn when the transcript arrives, reads its evidenced facts once and uses the approved WhatsApp template', async () => {
    const call = await inbound();
    await finish(call, null);
    await work();
    expect(await file(call)).toBeNull();
    expect(sent(call)).toEqual([]);
    // A call with no words yet asks nothing of Ben (the approved call-card rules, 5 Dec 2026).
    expect(
      (await withBusiness(t.db, seeded.first, listOpenExceptions)).filter(
        (e) => e.kind === 'call_to_reconcile' && e.conversationId === call.conversation_id,
      ),
    ).toEqual([]);
    await noteBridgeRecording(t.db, seeded.first, call.callSid, {
      ...call.deps,
      transcriber: createFakeTranscriber(transcript),
    });
    const model = client();
    await work(model);
    expect(sent(call)).toHaveLength(1);
    expect(model.calls.filter((c) => c.system.includes('completed call with Ben'))).toHaveLength(1);
    await work(model);
    expect(sent(call)).toHaveLength(1);
  });
  it('wakes live confirmed facts consumed while connected when completion has no transcript', async () => {
    const call = await inbound();
    await onOfficeAnswered(t.db, seeded.first, call.id, call.deps);
    await withBusiness(t.db, seeded.first, (scope) =>
      confirmBenCallFacts(scope, call.id, facts, actor, now()),
    );
    const model = client();
    const live = await work(model);
    expect(live.turns.length).toBeGreaterThan(0);
    expect(sent(call)).toEqual([]);
    expect((await file(call))?.file.stage).toBe('first_contact');
    await onInboundDialEnded(
      t.db,
      seeded.first,
      call.id,
      'business',
      { dialStatus: 'completed', dialCallSid: null, durationSeconds: 60 },
      call.deps,
    );
    await work(model);
    expect(sent(call)).toHaveLength(1);
    expect(sent(call)[0]).toMatchObject({ template: { id: APPROVED_TEMPLATES.video_request!.id } });
    expect(sent(call)[0]?.body).not.toMatch(/as discussed|talked about/i);
    const held = (await file(call))!;
    expect(held.file.stage).toBe('scoping');
    expect(held.file.job).toMatchObject({ type: facts.job, location: facts.postcode });
    expect(model.calls).toHaveLength(0);
    await onInboundDialEnded(
      t.db,
      seeded.first,
      call.id,
      'business',
      { dialStatus: 'completed', dialCallSid: null, durationSeconds: 60 },
      call.deps,
    );
    await work(model);
    expect(sent(call)).toHaveLength(1);
  });
  it('hands Ben-confirmed facts to scoping when the transcript is missing', async () => {
    const call = await inbound();
    await finish(call, null);
    await work();
    expect(sent(call)).toEqual([]);
    await withBusiness(t.db, seeded.first, (scope) =>
      confirmBenCallFacts(scope, call.id, facts, actor, now()),
    );
    const model = client();
    await work(model);
    expect(sent(call)).toHaveLength(1);
    expect((await file(call))?.file.stage).toBe('scoping');
    expect(model.calls).toHaveLength(0);
    await work(model);
    expect(sent(call)).toHaveLength(1);
  });
  it.each(['reading', 'delivery', 'fallback'] as const)(
    'does not acknowledge or begin scoping when a handyman takes the job before %s',
    async (timing) => {
      const call = await inbound();
      await finish(call);
      const held = await withBusiness(t.db, seeded.first, async (scope) => {
        const [bridge] = await scope.tx
          .select()
          .from(schema.bridgeCalls)
          .where(
            and(eq(schema.bridgeCalls.businessId, scope.businessId), eq(schema.bridgeCalls.id, call.id)),
          );
        return (await callFile(scope, bridge!))!;
      });
      await withBusiness(t.db, seeded.first, (scope) => priceTestJob(scope, held.jobId!));
      const contractorPartyId = seeded.first.parties.contractor;
      const [bridge] = await t.admin<{ turn_id: string }>(
        'select turn_id from bridge_calls where business_id=$1 and id=$2',
        [seeded.first.businessId, call.id],
      );
      // He claims the job: its lead now, as any claim on the Feed makes him.
      const accept = () =>
        withBusiness(t.db, seeded.first, async (scope) => {
          await assignLead(
            scope,
            { jobId: held.jobId!, contractorPartyId, by: partyActor(contractorPartyId) },
            at,
          );
        });
      const model = new FakeModelClient({
        specialist: async () => {
          if (timing === 'reading') await accept();
          return reading;
        },
      });
      const db = new Proxy(t.db, {
        get(target, key) {
          if (key !== 'transaction') return Reflect.get(target, key);
          return (async (...args: Parameters<typeof t.db.transaction>) => {
            const result = await target.transaction(...args);
            if (timing !== 'reading' && result && typeof result === 'object' && 'plan' in result)
              await accept();
            return result;
          }) as typeof t.db.transaction;
        },
      });
      if (timing === 'fallback') {
        const first = await sendMessage(
          t.db,
          seeded.first,
          {
            preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
              customerInputSequence(scope, call.customer_party_id),
            ),
            sender: 'system.call_bridge',
            approver: systemActor('call_bridge'),
            toPartyId: call.customer_party_id,
            body: 'Thanks for the call.',
            template: { id: 'post_call_followup_v1', variables: { '1': facts.name, '2': facts.job } },
            jobId: held.jobId!,
            idempotencyKey: randomUUID(),
          },
          { providers, now },
        );
        if (first.outcome !== 'sent') throw new Error('expected acknowledgement');
        await accept();
        expect(
          await deliveryReported(
            t.db,
            seeded.first,
            { deliveryId: first.deliveryId!, status: 'failed', code: 63024 },
            { providers, now },
          ),
        ).toMatchObject({ outcome: 'failed' });
        expect(sent(call)).toHaveLength(1);
        expect(sent(call)[0]?.channel).toBe('whatsapp');
      } else {
        const pass = handleCallTurn(db, seeded.first, bridge!.turn_id, { client: model, providers, now });
        if (timing === 'delivery')
          await expect(pass).rejects.toThrow('post-call acknowledgement not confirmed');
        else await pass;
        expect(model.calls).toHaveLength(1);
        expect(sent(call)).toEqual([]);
      }
      const after = (await file(call))!;
      expect(after.file.stage).toBe(held.file.stage);
      expect(after.file.turns.find((turn) => turn.id === bridge!.turn_id)?.handledBy).toBeUndefined();
      expect(
        (await withBusiness(t.db, seeded.first, (scope) => conversationControl(scope, held.conversationId)))
          .control,
      ).toBe('handyman');
    },
  );
  it.each(['done', 'closed', 'cancelled'] as const)(
    'opens a fresh enquiry after an old job is %s',
    async (stage) => {
      const old = await inbound();
      await withBusiness(t.db, seeded.first, (scope) =>
        confirmBenCallFacts(scope, old.id, facts, actor, now()),
      );
      const oldFile = (await file(old))!;
      await withBusiness(t.db, seeded.first, async (scope) => {
        await priceTestJob(scope, oldFile.jobId!);
        const contractorPartyId = seeded.first.parties.contractor;
        await assignLead(
          scope,
          { jobId: oldFile.jobId!, contractorPartyId, by: partyActor(contractorPartyId) },
          at,
        );
        const [job] = await scope.tx
          .select()
          .from(schema.jobs)
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, oldFile.jobId!)));
        await scope.tx
          .update(schema.jobs)
          .set({ stage })
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, oldFile.jobId!)));
        await appendEvent(scope, {
          type: 'job.stage_changed',
          subjectId: oldFile.jobId!,
          actor,
          payload: { from: job!.stage, to: stage },
          idempotencyKey: randomUUID(),
        });
      });
      // The old call rang out before they rang again: one call at a time reaches the office.
      await onInboundDialEnded(
        t.db,
        seeded.first,
        old.id,
        'business',
        { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
        old.deps,
      );
      const before = sent(old).length;
      const next = await inbound(old.phone);
      await finish(next);
      await work();
      const fresh = (await file(next))!;
      expect(fresh.jobId).not.toBe(oldFile.jobId);
      expect(fresh.file.stage).toBe('scoping');
      expect(sent(next)).toHaveLength(before + 1);
      expect(
        (await withBusiness(t.db, seeded.first, (scope) => conversationControl(scope, fresh.conversationId)))
          .control,
      ).toBe('desk');
      const [bridge] = await t.admin<{ job_id: string }>(
        'select job_id from bridge_calls where business_id=$1 and id=$2',
        [seeded.first.businessId, next.id],
      );
      expect(bridge?.job_id).toBe(fresh.jobId);
    },
  );
  it.each(['desk.human_reply', 'system.lead_followup'] as const)(
    'only a human operator follow-up suppresses the acknowledgement: %s',
    async (sender) => {
      const phone = `+447700900${phoneIndex++}`;
      await receiveMessage(
        t.db,
        seeded.first,
        {
          channel: 'whatsapp',
          from: phone,
          to: seeded.first.businessPhone,
          body: 'Please call me about the tap.',
          providerMessageId: randomUUID(),
        },
        { now },
      );
      const call = await inbound(phone);
      await finish(call);
      const followUp = await sendMessage(
        t.db,
        seeded.first,
        {
          preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
            customerInputSequence(scope, call.customer_party_id),
          ),
          sender,
          approver:
            sender === 'desk.human_reply'
              ? partyActor(seeded.first.parties.operator)
              : systemActor('lead_followup'),
          toPartyId: call.customer_party_id,
          body: 'Thanks for calling. We will help with the tap.',
          idempotencyKey: randomUUID(),
        },
        { providers, now: () => new Date(at.getTime() + 1000) },
      );
      expect(followUp.outcome).toBe('sent');
      if (followUp.outcome === 'sent' && sender === 'desk.human_reply') {
        await deliveryReported(
          t.db,
          seeded.first,
          { deliveryId: followUp.deliveryId!, status: 'delivered' },
          { providers, now },
        );
      }
      await work();
      expect(sent(call).filter((message) => message.body.includes('good to speak just now'))).toHaveLength(
        sender === 'desk.human_reply' ? 0 : 1,
      );
      expect((await file(call))?.file.stage).toBe('scoping');
    },
  );
  it('replaces all confirmed scoping facts after a failed acknowledgement and Ben correction', async () => {
    const call = await inbound();
    await finish(call);
    const [bridge] = await t.admin<{ turn_id: string }>(
      'select turn_id from bridge_calls where business_id=$1 and id=$2',
      [seeded.first.businessId, call.id],
    );
    const broken = createFakeProviders('broken');
    broken.messaging.failNext('whatsapp', call.phone, null);
    broken.messaging.failNext('sms', call.phone, null);
    await expect(
      handleCallTurn(t.db, seeded.first, bridge!.turn_id, { client: client(), providers: broken, now }),
    ).rejects.toThrow();
    const corrected = { name: 'Robin', postcode: 'NG8 1AA', job: 'repairing a fence', fit: 'clear' as const };
    await withBusiness(t.db, seeded.first, (scope) =>
      confirmBenCallFacts(scope, call.id, corrected, actor, now()),
    );
    await expect(
      handleCallTurn(t.db, seeded.first, bridge!.turn_id, { client: client(), providers, now }),
    ).rejects.toThrow('post-call acknowledgement not confirmed');
    const held = (await file(call))!;
    expect(factFor(held.file, 'customer_name')?.value).toBe(corrected.name);
    expect(held.file.job).toMatchObject({ location: corrected.postcode, type: corrected.job });
  });
  it("keeps the spelling of a name the customer typed over the call's (the captain, 6 Dec 2026)", async () => {
    const call = await inbound();
    await withBusiness(t.db, seeded.first, (scope) =>
      confirmPartyName(scope, {
        partyId: call.customer_party_id,
        name: 'Katharine',
        by: partyActor(call.customer_party_id),
        idempotencyKey: `typed-name:${call.id}`,
      }),
    );
    await withBusiness(t.db, seeded.first, (scope) =>
      confirmBenCallFacts(scope, call.id, { ...facts, name: 'Catherine' }, actor, now()),
    );
    await finish(call);
    await work(client());
    const [person] = await t.admin<{ display_name: string }>(
      'select display_name from parties where business_id=$1 and id=$2',
      [seeded.first.businessId, call.customer_party_id],
    );
    expect(person?.display_name).toBe('Katharine');
    expect((await file(call))?.file.parties[0]?.name).not.toBe('Catherine');
    for (const message of sent(call)) expect(message.body).not.toContain('Catherine');
  });
  it('stores no name when the intake facts hold a placeholder for it, and greets nobody by it', async () => {
    for (const name of ['Unknown', 'n/a']) {
      const call = await inbound();
      await withBusiness(t.db, seeded.first, (scope) =>
        confirmBenCallFacts(scope, call.id, { ...facts, name }, actor, now()),
      );
      await finish(call);
      await work();
      const [person] = await t.admin<{ display_name: string }>(
        'select display_name from parties where business_id=$1 and id=$2',
        [seeded.first.businessId, call.customer_party_id],
      );
      // The party stays unnamed: "Unknown" is identity's mark for no name, never a confirmed one.
      expect(person?.display_name).toBe('Unknown');
      const [confirmed] = await t.admin<{ n: number }>(
        "select count(*)::int as n from events where business_id=$1 and subject_id=$2 and type='party.name_confirmed'",
        [seeded.first.businessId, call.customer_party_id],
      );
      expect(confirmed?.n).toBe(0);
      expect((await file(call))?.file.parties[0]?.name ?? null).toBeNull();
      expect(factFor((await file(call))!.file, 'customer_name')).toBeNull();
      for (const message of sent(call)) expect(message.body).not.toMatch(/unknown|n\/a/i);
    }
  });
  it('does not confirm customer facts spoken only by Handyman', async () => {
    const call = await inbound();
    const suggestion = 'Alex, your postcode is NG9 2AB and the job is a leaking kitchen tap.';
    await finish(call, `[Customer]: Yes.\n[Handyman]: ${suggestion} ${reading.fitEvidence}`);
    await work(
      new FakeModelClient({
        specialist: () => ({
          ...reading,
          evidence: { name: suggestion, postcode: suggestion, job: suggestion },
        }),
      }),
    );
    // Not clear, so nothing is confirmed or scoped: only the generic request that claims no agreement.
    expect(sent(call)).toMatchObject([
      { channel: 'whatsapp', template: { id: APPROVED_TEMPLATES.video_request!.id } },
    ]);
    expect(factFor((await file(call))!.file, 'job_type')).toBeNull();
    expect((await file(call))?.file.stage).not.toBe('scoping');
  });
  it('raises no card for an uncertain call once the generic request is sent; a confirmed correction resumes the handoff', async () => {
    const call = await inbound();
    await finish(call);
    const model = new FakeModelClient({
      specialist: () => ({ ...reading, facts: { ...facts, fit: 'uncertain' }, fitEvidence: '' }),
    });
    await work(model);
    // Ruling 158: an answered call still gets the generic request, and is not scoped until Ben confirms it.
    expect(sent(call)).toHaveLength(1);
    expect(sent(call)[0]).toMatchObject({ template: { id: APPROVED_TEMPLATES.video_request!.id } });
    expect((await file(call))?.file.stage).not.toBe('scoping');
    // What the call evidences is on the brief, unconfirmed: not asked again, and no quote from it alone.
    const unconfirmed = (await file(call))!.file;
    expect(factFor(unconfirmed, 'location')?.value).toBe(facts.postcode);
    expect(factFor(unconfirmed, 'job_type')?.source).not.toHaveProperty('callConfirmed');
    expect(isReady(unconfirmed)).toBe(false);
    // The desk carries on in the chat, so Ben has no card (the founder's instruction of 23 Nov 2026).
    const conversationId = (await file(call))?.conversationId;
    expect(
      (await withBusiness(t.db, seeded.first, listOpenExceptions)).filter(
        (e) => e.conversationId === conversationId,
      ),
    ).toEqual([]);
    await withBusiness(t.db, seeded.first, (scope) =>
      confirmBenCallFacts(scope, call.id, facts, actor, now()),
    );
    await work(model);
    // The handoff reuses the one acknowledgement: no second message.
    expect(sent(call)).toHaveLength(1);
    expect((await file(call))?.file.stage).toBe('scoping');
    expect(factFor((await file(call))!.file, 'job_type')?.source).toMatchObject({ callConfirmed: true });
    expect(
      (await withBusiness(t.db, seeded.first, listOpenExceptions)).filter(
        (e) => e.key === `call_fit:${call.id}`,
      ),
    ).toEqual([]);
  });

  it('keeps the card for an uncertain call whose generic request could not be sent', async () => {
    const call = await inbound();
    await finish(call);
    // They have opted out of messages: nothing is sent after the call, so it is on Ben's desk.
    await optOut(call);
    const model = new FakeModelClient({
      specialist: () => ({ ...reading, facts: { ...facts, fit: 'uncertain' }, fitEvidence: '' }),
    });
    await work(model);
    expect(model.calls).toHaveLength(1);
    expect(sent(call)).toEqual([]);
    const conversationId = (await file(call))?.conversationId;
    expect(
      (await withBusiness(t.db, seeded.first, listOpenExceptions))
        .filter((e) => e.conversationId === conversationId)
        .map((e) => ({ reason: e.reason, key: e.key })),
    ).toEqual([{ reason: 'call_fit_uncertain', key: `call_fit:${call.id}` }]);
  });

  it('sends nothing after a call that is not a fit', async () => {
    const call = await inbound();
    await finish(call);
    await work(
      new FakeModelClient({
        specialist: () => ({ ...reading, facts: { ...facts, fit: 'not_fit' }, fitEvidence: '' }),
      }),
    );
    expect(sent(call)).toEqual([]);
    const conversationId = (await file(call))?.conversationId;
    expect(
      (await withBusiness(t.db, seeded.first, listOpenExceptions)).some(
        (e) => e.reason === 'call_not_fit' && e.conversationId === conversationId,
      ),
    ).toBe(true);
  });
});

describe('input and ownership that land during the post-call read', () => {
  it.each([
    ['a correction', 'clear'],
    ['a correction', 'uncertain'],
    ['a takeover', 'clear'],
    ['a takeover', 'uncertain'],
  ] as const)('%s wins over a %s reading', async (what, fit) => {
    const call = await inbound();
    await finish(call);
    const [row] = await t.admin<{ turn_id: string }>('select turn_id from bridge_calls where id = $1', [
      call.id,
    ]);
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let reads = 0;
    const model = new FakeModelClient({
      specialist: async () => {
        reads++;
        started();
        await paused;
        return fit === 'clear' ? reading : { ...reading, facts: { ...facts, fit }, fitEvidence: '' };
      },
    });
    const read = handleCallTurn(t.db, seeded.first, row!.turn_id, { client: model, providers, now });
    await entered;
    if (what === 'a correction')
      await receiveMessage(
        t.db,
        seeded.first,
        {
          channel: 'sms',
          from: call.phone,
          to: seeded.first.businessPhone,
          body: 'Sorry, my name is Sam, not Alex.',
          providerMessageId: randomUUID(),
        },
        { now },
      );
    else {
      const held = await file(call);
      await withBusiness(t.db, seeded.first, (scope) =>
        takeThread(scope, {
          conversationId: held!.conversationId,
          by: partyActor(seeded.first.parties.operator),
          idempotencyKey: randomUUID(),
          at,
        }),
      );
    }
    resume();
    expect(await read).toEqual({ outcome: 'skipped', reason: 'call' });
    expect(await handleCallTurn(t.db, seeded.first, row!.turn_id, { client: model, providers, now })).toEqual(
      { outcome: 'skipped', reason: 'call' },
    );
    expect(reads).toBe(1);
    const held = await file(call);
    expect(factFor(held!.file, 'customer_name')).toBeNull();
    expect(held?.file.stage).not.toBe('scoping');
    expect(held?.file.waits ?? []).toEqual([]);
    const [party] = await t.admin<{ display_name: string | null }>(
      'select display_name from parties where id = $1',
      [call.customer_party_id],
    );
    expect(party?.display_name).not.toBe('Alex');
    expect(
      (await withBusiness(t.db, seeded.first, listOpenExceptions)).filter((e) =>
        [`call_fit:${call.id}`, `call_handoff:${call.id}`].includes(e.key),
      ),
    ).toEqual([]);
    expect(sent(call)).toEqual([]);
  });
});

describe('post-call template selection and delivery', () => {
  it('sends the approved call-aware video ask with the job as slot 2 once configured, and the generic one before (HAO-651)', async () => {
    const sid = 'HX0123456789abcdef0123456789abcdef';
    const configure = (value: Record<string, unknown>) =>
      withBusiness(t.db, seeded.first, (scope) =>
        writeSetting(scope, { key: 'comms.approved_templates', value, by: actor }),
      );
    const run = async (discussion: string) => {
      const phone = `+447700900${phoneIndex++}`;
      const call = await inbound(phone);
      await finish(call, transcript.replace('Send over photos here.', discussion));
      await work();
      return sent(call);
    };
    expect(await run('We will continue on WhatsApp.')).toMatchObject([
      { template: { id: APPROVED_TEMPLATES.video_request!.id } },
    ]);
    await configure({ video_request_call_v1: { id: sid, approved: true } });
    try {
      const went = await run('We will continue on WhatsApp.');
      expect(went).toMatchObject([
        { template: { id: sid, variables: { '1': 'Alex', '2': 'your leaking kitchen tap' } } },
      ]);
    } finally {
      await configure({});
    }
  });
  it.each([
    [
      'Please send a video of the tap.',
      "Hi Alex, good to speak just now. As we said, could you send us a quick video of your leaking kitchen tap? It helps us see exactly what's needed to price it.",
    ],
    [
      'Send over photos here.',
      "Hi Alex, good to speak just now about your leaking kitchen tap. Whenever you get a chance, send us the photos we talked about and we'll get your price over.",
    ],
    [
      // The founder, 26 Nov 2026: a call that named the job gets an ask that carries it and says why.
      'We will continue on WhatsApp.',
      'Hi Alex, thanks for the call just now about your leaking kitchen tap. So we can price it without a visit, could you send us a quick video of it? Talk us through what needs doing as you film.',
    ],
  ])('delivers approved open-window copy and SMS fallback for %s', async (discussion, body) => {
    const phone = `+447700900${phoneIndex++}`;
    await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: phone,
        to: seeded.first.businessPhone,
        body: 'Please help with the tap.',
        providerMessageId: randomUUID(),
      },
      { now: () => new Date(at.getTime() - 60_000) },
    );
    const call = await inbound(phone);
    await finish(call, transcript.replace('Send over photos here.', discussion));
    await work();
    expect(sent(call)).toHaveLength(1);
    expect(sent(call)[0]?.body).toBe(body);
    const [delivery] = await t.admin<{ id: string }>(
      'select t.delivery_id as id from turns t join conversations c on c.business_id = t.business_id and c.id = t.conversation_id where t.body = $1 and c.party_id = $2',
      [body, call.customer_party_id],
    );
    await deliveryReported(
      t.db,
      seeded.first,
      { deliveryId: delivery!.id, status: 'failed', code: 63024 },
      { providers, now },
    );
    expect(sent(call)).toHaveLength(2);
    expect(sent(call).at(-1)).toMatchObject({ channel: 'sms', body });
    const broken = createFakeProviders(randomUUID());
    broken.messaging.failNext('whatsapp', call.phone, 63024);
    expect(
      await sendMessage(
        t.db,
        seeded.first,
        {
          sender: 'system.call_bridge',
          approver: systemActor('call_bridge'),
          preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
            customerInputSequence(scope, call.customer_party_id),
          ),
          toPartyId: call.customer_party_id,
          channel: 'whatsapp',
          postCallFollowup: true,
          body,
          idempotencyKey: randomUUID(),
        },
        { providers: broken, now },
      ),
    ).toMatchObject({ outcome: 'sent', channel: 'sms' });
    expect(broken.messaging.sent).toHaveLength(1);
    expect(broken.messaging.sent[0]).toMatchObject({ channel: 'sms', body });
  });

  it.each([
    ['Send over photos here.', 'post_call_followup_v1'],
    ['Please send a video of the tap.', '1_contact_generic'],
    ['We will continue on WhatsApp.', 'video_request'],
    ['No photos or video needed.', 'video_request'],
    ["I'll send you a video explaining the repair.", 'video_request'],
    ["I'll send you photos of the replacement.", 'video_request'],
    ['We talked about the video.', 'video_request'],
    ['We discussed photos of the tap.', 'video_request'],
    ['Could you send me a video of the tap?', '1_contact_generic'],
    ['Please share photos with us.', 'post_call_followup_v1'],
    ['Please do not send photos.', 'video_request'],
    ['Send a video to the customer.', 'video_request'],
  ])('uses one approved template for %s, including duplicate callbacks', async (discussion, purpose) => {
    const call = await inbound();
    await finish(call, transcript.replace('Send over photos here.', discussion));
    await work();
    await work();
    const messages = sent(call);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      channel: 'whatsapp',
      template: { id: APPROVED_TEMPLATES[purpose!]!.id },
    });
    if (purpose === 'video_request') expect(messages[0]?.body).not.toMatch(/as discussed|talked about/i);
    expect((await file(call))?.file.stage).toBe('scoping');
  });

  // The captain, 6 Dec 2026: "Asking for a video messages are not generic and need to have strict
  // critera on when". Ruling 282: the video is asked for once.
  describe('a video ask Ben did not make on the call goes only while nothing shows the job yet', () => {
    const asksNothing = transcript.replace('Send over photos here.', 'We will continue on WhatsApp.');

    it('asks once, and sends nothing after a second call while the job is still being scoped', async () => {
      const first = await inbound();
      await finish(first, asksNothing);
      await work();
      expect(sent(first)).toMatchObject([{ template: { id: APPROVED_TEMPLATES.video_request!.id } }]);
      const again = await inbound(first.phone);
      await finish(again, asksNothing);
      await work();
      expect(sent(again)).toHaveLength(1);
      expect((await file(again))!.file.stage).toBe('scoping');
    });

    it('sends nothing to a caller who has already sent a photo of the job', async () => {
      const phone = `+447700900${phoneIndex++}`;
      const wrote = new Date(at.getTime() - 60_000);
      await receiveMessage(
        t.db,
        seeded.first,
        {
          channel: 'whatsapp',
          from: phone,
          to: seeded.first.businessPhone,
          body: 'This is the tap that keeps leaking.',
          media: [{ contentType: 'image/jpeg', ref: 'tap-photo' }],
          providerMessageId: randomUUID(),
        },
        { now: () => wrote },
      );
      const image = {
        bytes: new Uint8Array(readFileSync(join(JOURNEY_MEDIA_DIR, 'dripping-tap.jpg'))),
        contentType: 'image/jpeg',
      };
      await workDeskQueue(t.db, seeded.first, {
        providers,
        now,
        quietMs: 0,
        media: { store: memoryObjectStore({ durability: 'stored' }), provider: { read: async () => image } },
        desk: {
          client: modelLayer({
            text: new FakeModelClient({
              router: () => routerReading({ turnKind: 'answer' }),
              specialist: () => scopingReading({ facts: [], answeredSubjects: [] }),
              composer: () => composerWrites('Thanks, that helps. What is the postcode?'),
            }),
            describe: async () => ({
              ok: true as const,
              description: 'A kitchen mixer tap dripping from its spout.',
              confidence: 'high' as const,
              model: 'scripted-vision',
              usage: null,
              durationMs: 1,
            }),
          }),
        },
      });
      const call = await inbound(phone);
      const scoped = (await file(call))!;
      expect(scoped.file.turns.some((turn) => turn.media.length > 0)).toBe(true);
      expect(everAsked(scoped.file, 'media')).toBe(false);
      const before = sent(call).length;
      await finish(call, asksNothing);
      await work();
      expect(sent(call).slice(before)).toEqual([]);
    });
  });

  it.each(['post_call_followup_v1', '1_contact_generic', 'video_request'])(
    'falls back to its approved copy by SMS, never free text, for a mobile not on WhatsApp (%s)',
    async (purpose) => {
      const askFor = async (call: Awaited<ReturnType<typeof inbound>>) => ({
        preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
          customerInputSequence(scope, call.customer_party_id),
        ),
        sender: 'system.call_bridge' as const,
        approver: systemActor('call_bridge'),
        toPartyId: call.customer_party_id,
        body: 'Unapproved copy must not leave.',
        template: { id: purpose, variables: { '1': 'Unknown', '2': 'Unknown' } },
        idempotencyKey: randomUUID(),
      });
      const call = await inbound();
      const broken = createFakeProviders(randomUUID());
      broken.messaging.failNext('whatsapp', call.phone, 63024);
      // The captain, 26 Oct 2026: a UK mobile not on WhatsApp gets the same approved words by SMS.
      expect(
        await sendMessage(t.db, seeded.first, await askFor(call), { providers: broken, now }),
      ).toMatchObject({
        outcome: 'sent',
        channel: 'sms',
      });
      expect(broken.messaging.sent).toHaveLength(1);
      expect(broken.messaging.sent[0]).toMatchObject({ channel: 'sms' });
      expect(broken.messaging.sent[0]?.body).toMatch(/^Hi there,/);
      expect(broken.messaging.sent[0]?.body).not.toContain('Unapproved copy');
      // Another caller: the first one's number is now remembered as refused, and WhatsApp is not asked.
      // The office takes one call at a time, so the first call ends before this one rings.
      await onInboundDialEnded(
        t.db,
        seeded.first,
        call.id,
        'business',
        { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
        call.deps,
      );
      const input = await askFor(await inbound());
      const healthy = createFakeProviders(randomUUID());
      const result = await sendMessage(t.db, seeded.first, input, { providers: healthy, now });
      if (result.outcome !== 'sent') throw new Error('expected template acknowledgement');
      expect(healthy.messaging.sent).toHaveLength(1);
      expect(healthy.messaging.sent[0]?.body).toMatch(/^Hi there,/);
      expect(healthy.messaging.sent[0]?.body).not.toMatch(/Unknown/);
      // Rejected after acceptance: the same approved copy follows by SMS.
      await deliveryReported(
        t.db,
        seeded.first,
        { deliveryId: result.deliveryId!, status: 'failed', code: 63024 },
        { providers: healthy, now },
      );
      expect(healthy.messaging.sent).toHaveLength(2);
      expect(healthy.messaging.sent[1]).toMatchObject({
        channel: 'sms',
        body: healthy.messaging.sent[0]?.body,
      });
      expect(
        await sendMessage(
          t.db,
          seeded.first,
          { ...input, channel: 'sms', idempotencyKey: randomUUID() },
          { providers: healthy, now },
        ),
      ).toMatchObject({ outcome: 'refused' });
      expect(healthy.messaging.sent).toHaveLength(2);
    },
  );
});

// Intent (captain, 17 Dec 2026, rule C9): an unclear call where Ben asked for photos or a video gets
// his ask in words that claim the conversation, not the job or a price; the time the customer asked
// to be rung is a note for whoever rings next, in no message and no booking (rule C3). Replay 904.
describe('an unclear call where Ben asked for photos (rule C9, replay 904)', () => {
  const unclear = (ringAt: string | null = 'after 5') =>
    new FakeModelClient({
      router: () => routerReading({ turnKind: 'answer' }),
      specialist: (call) =>
        call.system.includes('completed call with Ben')
          ? { ...reading, facts: { ...facts, fit: 'uncertain' as const }, fitEvidence: '', ringAt }
          : scopingReading({ facts: [], answeredSubjects: [] }),
      composer: () => composerWrites('Thanks. A photo of the tap would help if easy.'),
    });
  const callOf = (ask: string, customerWords = 'Can you ring me after 5?') =>
    `[Customer]: I am Alex. The postcode is NG9 2AB. I need help with a leaking kitchen tap. ${customerWords}\n[Handyman]: ${ask}`;
  const windowOpen = (phone: string) =>
    receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: phone,
        to: seeded.first.businessPhone,
        body: 'Please help with the tap.',
        providerMessageId: randomUUID(),
      },
      { now: () => new Date(at.getTime() - 60_000) },
    );
  const configure = (value: Record<string, unknown>) =>
    withBusiness(t.db, seeded.first, (scope) =>
      writeSetting(scope, { key: 'comms.approved_templates', value, by: actor }),
    );

  it("sends Ben's ask in the open window, claims neither the job nor a price, and keeps the ring time as a note only", async () => {
    const phone = `+447700900${phoneIndex++}`;
    await windowOpen(phone);
    const call = await inbound(phone);
    await finish(call, callOf('Send the photos when you can.'));
    await work(unclear());
    expect(sent(call)).toHaveLength(1);
    expect(sent(call)[0]?.body).toBe(
      'Hi Alex, good to speak just now about your leaking kitchen tap. Whenever you can, send us the photos we talked about and we will take a look.',
    );
    expect(sent(call)[0]?.body).not.toMatch(/price|after 5|ring|call you/i);
    const held = (await file(call))!;
    expect(factFor(held.file, 'call_back_time')?.value).toBe('after 5');
    expect(held.file.stage).not.toBe('scoping');
    // No call time is booked (rule C3).
    expect(held.file.callOffer?.history.some((event) => /book/i.test(event.event)) ?? false).toBe(false);
  });

  it('asks for a video in the same words when that is what Ben asked for', async () => {
    const phone = `+447700900${phoneIndex++}`;
    await windowOpen(phone);
    const call = await inbound(phone);
    await finish(call, callOf('Please send a video of the tap.', 'Thanks.'));
    await work(unclear(null));
    expect(sent(call)[0]?.body).toBe(
      'Hi Alex, good to speak just now about your leaking kitchen tap. Whenever you can, send us the video we talked about and we will take a look.',
    );
    expect(factFor((await file(call))!.file, 'call_back_time')).toBeNull();
  });

  it('sends the new utility template once approved, and the generic request until then', async () => {
    const sid = 'HX0123456789abcdef0123456789abcdef';
    const run = async () => {
      const call = await inbound();
      await finish(call, callOf('Send the photos when you can.'));
      await work(unclear());
      return sent(call);
    };
    expect(await run()).toMatchObject([{ template: { id: APPROVED_TEMPLATES.video_request!.id } }]);
    await configure({ [POST_CALL_BENS_ASK_TEMPLATE]: { id: sid, approved: true } });
    try {
      expect(await run()).toMatchObject([
        { template: { id: sid, variables: { '1': 'Alex', '2': 'your leaking kitchen tap' } } },
      ]);
    } finally {
      await configure({});
    }
  });

  it('keeps only a ring time the customer said, and puts it on the card of a request that could not be sent', async () => {
    const call = await inbound();
    await finish(call, callOf('Send the photos when you can.'));
    await optOut(call);
    await work(unclear('at 9'));
    expect(factFor((await file(call))!.file, 'call_back_time')).toBeNull();
    const again = await inbound();
    await finish(again, callOf('Send the photos when you can.'));
    await optOut(again);
    await work(unclear());
    const conversationId = (await file(again))?.conversationId;
    const [card] = (await withBusiness(t.db, seeded.first, listOpenExceptions)).filter(
      (e) => e.conversationId === conversationId,
    );
    expect(card).toMatchObject({ reason: 'call_fit_uncertain', context: { ringNote: 'after 5' } });
  });

  it('still sends the generic request when Ben asked for nothing', async () => {
    const call = await inbound();
    await finish(call, callOf('Let me check and come back to you.', 'Thanks.'));
    await work(unclear(null));
    expect(sent(call)).toMatchObject([{ template: { id: APPROVED_TEMPLATES.video_request!.id } }]);
  });
});

describe('the words a follow-up uses for the job and the name', () => {
  it('reads as English after "about" (the captain, 26 Oct 2026: "about your leaking kitchen tap")', () => {
    expect(jobPhrase('leaking kitchen tap')).toBe('your leaking kitchen tap');
    expect(jobPhrase('my back gate')).toBe('your back gate');
    expect(jobPhrase('two shelves')).toBe('two shelves');
    expect(jobPhrase('a sticking door')).toBe('a sticking door');
    expect(jobPhrase('fix a sticking door')).toBe('fixing a sticking door');
    expect(jobPhrase('Unknown')).toBe('the job');
    expect(jobPhrase('  ')).toBe('the job');
  });
  it('names the job as a short title in the video ask that carries it (the founder, 26 Nov 2026)', () => {
    expect(jobTitle('TV mounting')).toBe('TV mounting');
    expect(jobTitle('my bath panel')).toBe('bath panel');
    expect(jobTitle('The leaking kitchen tap.')).toBe('leaking kitchen tap');
    expect(jobTitle('Unknown')).toBeNull();
    expect(jobTitle('')).toBeNull();
  });
  it('greets by the first name only, and by nobody when the record has no name', () => {
    expect(greetingName('Alex Example')).toBe('Alex');
    expect(greetingName('Unknown')).toBe('');
    expect(greetingName('+447700900201')).toBe('');
  });
});

// Intent (30 Nov 2026): an answered call with no transcript still gets the follow-up, and the
// follow-up starts the reminder schedule. Neither happened before.
describe('an answered call whose words never arrive, and the reminders after the ask', () => {
  const after = (ms: number) => new Date(at.getTime() + ms);
  const workAt = (time: Date, model: FakeModelClient) =>
    workDeskQueue(t.db, seeded.first, { providers, now: () => time, desk: { client: model } });
  // A pass takes every turn that is due, so what earlier tests left waiting is settled first.
  beforeEach(async () => {
    await t.admin(
      "update event_outbox set status='delivered' where topic='desk.inbound' and status='pending'",
    );
  });
  const nudgeJobs = async (caseFileId: string) =>
    t.admin<{ payload: { caseFileId: string; fromTurnId: string } }>(
      `select payload from queue.jobs
       where business_id = $1 and type = 'lead.nudges.start' and payload->>'caseFileId' = $2`,
      [seeded.first.businessId, caseFileId],
    );
  const fitCards = async (bridgeId: string) =>
    (await withBusiness(t.db, seeded.first, listOpenExceptions)).filter(
      (e) => e.key === `call_fit:${bridgeId}`,
    );

  it('sends the generic request once the transcript has had its time, claiming nothing was discussed', async () => {
    const call = await inbound();
    await finish(call, null);
    const model = client();
    await workAt(at, model);
    await workAt(after(TRANSCRIPT_WAIT_MS - 1000), model);
    expect(sent(call)).toEqual([]);
    await workAt(after(TRANSCRIPT_WAIT_MS), model);
    expect(sent(call)).toMatchObject([
      { channel: 'whatsapp', template: { id: APPROVED_TEMPLATES.video_request!.id } },
    ]);
    expect(sent(call)[0]!.body).toMatch(/^Hi there,/);
    expect(sent(call)[0]!.body).not.toMatch(/as discussed|talked about|good to speak/i);
    expect(model.calls.filter((c) => c.role === 'specialist')).toEqual([]);
    expect(await fitCards(call.id)).toEqual([]);

    // The words arrive afterwards: they are read, and nothing is sent a second time.
    await noteBridgeRecording(t.db, seeded.first, call.callSid, {
      ...call.deps,
      transcriber: createFakeTranscriber(transcript),
    });
    await workAt(after(TRANSCRIPT_WAIT_MS + 60_000), model);
    expect(model.calls.filter((c) => c.role === 'specialist')).toHaveLength(1);
    expect(sent(call)).toHaveLength(1);
    const held = (await file(call))!;
    expect(held.file.stage).toBe('scoping');
    expect(factFor(held.file, 'location')?.value).toBe(facts.postcode);
    expect(await nudgeJobs(held.file.id)).toHaveLength(1);
  });

  it('does not wait for a transcript that cannot come, with recording off', async () => {
    const record = (value: boolean) =>
      withBusiness(t.db, seeded.first, (scope) =>
        writeSetting(scope, { key: 'call.recording', value, by: actor }),
      );
    await record(false);
    try {
      const call = await inbound();
      await onOfficeAnswered(t.db, seeded.first, call.id, call.deps);
      await onInboundDialEnded(
        t.db,
        seeded.first,
        call.id,
        'business',
        { dialStatus: 'completed', dialCallSid: null, durationSeconds: 60 },
        call.deps,
      );
      await workAt(at, client());
      expect(sent(call)).toMatchObject([{ template: { id: APPROVED_TEMPLATES.video_request!.id } }]);
    } finally {
      await record(true);
    }
  });

  /** A caller whose first call was scoped, with their case at `quoted`. */
  async function quotedCaller() {
    const first = await inbound();
    await finish(first);
    await workAt(at, client());
    const held = (await file(first))!;
    await withBusiness(t.db, seeded.first, async (scope) => {
      let stored = (await loadCaseFile(scope, held.file.id))!;
      for (const stage of ['ready', 'quoted'] as const) {
        const moved = setStage(stored.file, stage, 'the quote went', { now });
        if (!moved.ok) throw new Error(moved.reason);
        stored = await saveCaseFile(scope, stored, { by: actor, now: at });
      }
    });
    return { phone: first.phone, jobId: held.jobId! };
  }

  // The bug (4 Dec 2026): a customer tapped Book, rang and said nothing, and their quote page then
  // said the quote was being updated, with nobody updating it.
  describe('a call after the quote has gone', () => {
    async function approvedQuote(approver: 'Ben' | 'Handy' = 'Ben') {
      const { phone, jobId } = await quotedCaller();
      const { versionId } = await withBusiness(t.db, seeded.first, (scope) =>
        draftTestQuote(scope, jobId, [
          { title: 'Replace the kitchen tap', category: 'plumbing_minor', pricePence: 12_300, minutes: 60 },
        ]),
      );
      if (approver === 'Handy')
        await withBusiness(t.db, seeded.first, (scope) => approveForPicks(scope, versionId, at));
      else
        await approveOrEditQuote(
          t.db,
          seeded.first,
          { versionId, byPartyId: seeded.first.parties.operator },
          at,
        );
      const link = async (time: Date) =>
        (await withBusiness(t.db, seeded.first, (scope) => quoteLinkStandingOf(scope, jobId, time))).standing;
      expect(await link(at)).toBe('open');
      return { phone, jobId, link };
    }

    it('leaves the quote open when the call had no length', async () => {
      const { phone, link } = await approvedQuote();
      await finish(await inbound(phone), null, 0);
      expect(await link(at)).toBe('open');
      await workAt(after(TRANSCRIPT_WAIT_MS), client());
      expect(await link(after(TRANSCRIPT_WAIT_MS))).toBe('open');
    });

    it('closes the quote while what was said may still arrive, and opens it when nothing does', async () => {
      const { phone, link } = await approvedQuote();
      await finish(await inbound(phone), null);
      await workAt(after(TRANSCRIPT_WAIT_MS - 1000), client());
      expect(await link(after(TRANSCRIPT_WAIT_MS - 1000))).toBe('frozen');
      await workAt(after(TRANSCRIPT_WAIT_MS), client());
      expect(await link(after(TRANSCRIPT_WAIT_MS))).toBe('open');
    });

    it('closes the quote for a call that asks for a change, until it is answered', async () => {
      const { phone, link } = await approvedQuote();
      const call = await inbound(phone);
      await finish(
        call,
        '[Customer]: Could you do the bathroom tap as well?\n[Handyman]: I will have to look at the price.',
      );
      // Ben holds the chat, so the desk sends nothing after the call.
      const { conversationId } = (await file(call))!;
      await withBusiness(t.db, seeded.first, (scope) =>
        takeThread(scope, {
          conversationId,
          by: partyActor(seeded.first.parties.operator),
          idempotencyKey: randomUUID(),
          at,
        }),
      );
      await workAt(at, client());
      expect(await link(at)).toBe('frozen');
    });

    // Intent (4 Dec 2026): a customer asked for the bathroom tap on a call, and the quote reopened at
    // the old price with the tap not in it.
    const changing = (work: 'changed' | 'withdrawn' = 'changed') =>
      new FakeModelClient({
        router: () => routerReading({ turnKind: 'answer' }),
        specialist: (call) =>
          call.system === CALL_CHANGE_SYSTEM ? { work } : scopingReading({ facts: [], answeredSubjects: [] }),
        composer: () => composerWrites('You are welcome.'),
      });
    const asksForMore =
      '[Customer]: Could you do the bathroom tap as well?\n[Handyman]: I will have to look at the price.';

    // Neither can be asked about: Ben's price is his to change, and Handy's has no WhatsApp window open.
    it.each(['Ben', 'Handy'] as const)(
      'closes a quote %s priced for a call that asks for more work, until Ben rules on it',
      async (approver) => {
        const { phone, jobId, link } = await approvedQuote(approver);
        const call = await inbound(phone);
        const before = sent(call).length;
        await finish(call, asksForMore);
        await workAt(at, changing());
        expect(await link(at)).toBe('frozen');
        expect(sent(call)).toHaveLength(before);

        const [card] = (await withBusiness(t.db, seeded.first, listOpenExceptions)).filter(
          (row) => row.jobId === jobId && row.reason === 'quote_frozen',
        );
        await withBusiness(t.db, seeded.first, (scope) =>
          resolveException(scope, {
            key: card!.key,
            resolution: 'cleared',
            by: partyActor(seeded.first.parties.operator),
            note: 'The bathroom tap is for another time',
          }),
        );
        expect(await link(at)).toBe('open');
      },
    );

    // Intent: change 2 of the approved landlord plan (tenant repairs): a tenant never sees a price,
    // and the quote asked about after their call is their landlord's.
    it('asks a tenant who rings about more work to update the quote for their landlord', async () => {
      const { phone, jobId } = await quotedCaller();
      await withBusiness(t.db, seeded.first, async (scope) => {
        const writing = { by: actor, createdFrom: 'staff' as const };
        const landlord = await addLandlord(scope, {
          ...writing,
          name: 'Priya Shah',
          phone: '+447700900995',
          kind: 'landlord',
        });
        const { propertyId } = await addHome(scope, {
          ...writing,
          landlordId: landlord.landlordId,
          address: '14 Elm Road, Beeston, NG9 2AB',
          tenants: [{ name: 'Alex', phone }],
        });
        await scope.tx
          .update(schema.jobs)
          .set({ propertyId })
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
        await appendEvent(scope, {
          type: 'job.enquiry_projected',
          actor,
          subjectId: jobId,
          payload: { scopeVersion: 1 },
          idempotencyKey: `post-call:moved:${jobId}`,
          jobId,
        });
        expect(await handRepairToLandlord(scope, { jobId, by: actor })).toBe(true);
        const { versionId } = await draftTestQuote(scope, jobId, [
          { title: 'Replace the kitchen tap', category: 'plumbing_minor', pricePence: 12_300, minutes: 60 },
        ]);
        await approveForPicks(scope, versionId, at);
      });
      await receiveMessage(
        t.db,
        seeded.first,
        {
          channel: 'whatsapp',
          from: phone,
          to: seeded.first.businessPhone,
          body: 'Thanks for your help',
          providerMessageId: randomUUID(),
        },
        { now },
      );
      const replied = after(60_000);
      await workAt(replied, changing());
      const call = await inbound(phone);
      const before = sent(call).length;
      await finish(call, asksForMore);
      await workAt(replied, changing());
      expect(sent(call).slice(before)).toMatchObject([
        {
          body: "Hi Alex, thanks for calling. The change you asked about isn't in the quote for your landlord yet. Shall we update the quote for your landlord?",
        },
      ]);
    });

    it('keeps the quote closed when the customer writes again before the call is read', async () => {
      const { phone, link } = await approvedQuote();
      const call = await inbound(phone);
      await finish(call, asksForMore);
      await receiveMessage(
        t.db,
        seeded.first,
        {
          channel: 'whatsapp',
          from: phone,
          to: seeded.first.businessPhone,
          body: 'Thanks for your help',
          providerMessageId: randomUUID(),
        },
        { now },
      );
      await workAt(at, changing());
      await workAt(after(60_000), changing());
      await workAt(after(120_000), changing());
      expect(await link(after(120_000))).toBe('frozen');
    });

    /** An unsent price of Handy's, then a call that asks for more work and the question that follows it. */
    async function askedAboutAnUnsentQuote() {
      const { phone, jobId } = await approvedQuote('Handy');
      const writes = (body: string) =>
        receiveMessage(
          t.db,
          seeded.first,
          {
            channel: 'whatsapp',
            from: phone,
            to: seeded.first.businessPhone,
            body,
            providerMessageId: randomUUID(),
          },
          { now },
        );
      await writes('Thanks for your help');
      const replied = after(60_000);
      await workAt(replied, changing());
      const call = await inbound(phone);
      await finish(call, asksForMore);
      await workAt(replied, changing());
      expect(sent(call).at(-1)).toMatchObject({
        body: expect.stringMatching(/Shall we update your quote\?$/),
      });

      /** The queued send of the job's standing price. */
      const send = async (time: Date) => {
        const quote = (await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId)))!;
        return retryApprovedQuoteLink(t.db, seeded.first, {
          jobId,
          quoteId: quote.quoteId,
          versionId: quote.current!.id,
          providers,
          publicSiteOrigin: 'https://quotes.example.invalid',
          now: time,
        });
      };
      return { jobId, writes, replied, send };
    }

    // The approved plan for quotes to send themselves (December 2026): once a call has changed the work
    // of a quote that has not gone, the old price does not go while the question about it is open.
    it('holds back an unsent quote while the question about a call’s change is open, and sends it on a no', async () => {
      const { writes, replied, send } = await askedAboutAnUnsentQuote();
      expect(await send(replied)).toBe('unread');
      await writes('No, leave it as it is');
      // The question waits for two days, so the router's reading of her answer ends it (`requoteAnswer`).
      await workAt(
        after(120_000),
        new FakeModelClient({
          router: () => routerReading({ turnKind: 'answer', requoteAnswer: 'no' }),
          specialist: (call) =>
            call.system === CALL_CHANGE_SYSTEM
              ? { work: 'changed' }
              : scopingReading({ facts: [], answeredSubjects: [] }),
          composer: () => composerWrites('You are welcome.'),
        }),
      );
      expect(await send(after(120_000))).toBe('sent');
    });

    // The same plan: an approved price sends itself, and the question was about the one before it.
    it('sends a price approved after the question about a call’s change', async () => {
      const { jobId, replied, send } = await askedAboutAnUnsentQuote();
      const standing = (await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId)))!
        .current!;
      const approved = new Date(replied.getTime() + 60_000);
      const revised = await approveOrEditQuote(
        t.db,
        seeded.first,
        {
          versionId: standing.id,
          byPartyId: seeded.first.parties.operator,
          edit: { lines: [{ lineKey: standing.lines[0]!.lineKey, minutes: 90 }] },
        },
        approved,
      );
      expect(revised.status).toBe('approved');
      expect(await send(approved)).toBe('sent');
    });

    // With their WhatsApp window open, a change to this price would be asked about.
    it('asks nothing and closes the quote when the customer cancels on a call', async () => {
      const { phone, link } = await approvedQuote('Handy');
      await receiveMessage(
        t.db,
        seeded.first,
        {
          channel: 'whatsapp',
          from: phone,
          to: seeded.first.businessPhone,
          body: 'Thanks for your help',
          providerMessageId: randomUUID(),
        },
        { now },
      );
      const replied = after(60_000);
      await workAt(replied, changing());
      expect(await link(replied)).toBe('open');
      const call = await inbound(phone);
      const before = sent(call).length;
      await finish(call, '[Customer]: I have had the tap done, so please cancel it.\n[Handyman]: Will do.');
      await workAt(replied, changing('withdrawn'));
      expect(await link(replied)).toBe('frozen');
      expect(sent(call)).toHaveLength(before);
    });

    // The captain, 6 Dec 2026, on a customer who had sent photos and had their quote, then rang and
    // was texted for a video: "Asking for a video messages are not generic and need to have strict
    // critera on when".
    describe('the follow-up to a call about a quoted job asks for media only when Ben did', () => {
      const asksAboutTheQuote =
        '[Customer]: I am Alex. The postcode is NG9 2AB. I need help with a leaking kitchen tap. Does the quote include the new tap?\n[Handyman]: Yes, we can take that tap job in NG9 2AB. The new tap is on the quote.';
      const quoteFollowup = {
        kind: 'quote' as const,
        text: 'Hi Alex, thanks for calling. As we said, the new tap is on your quote. Reply here if you want anything changed.',
      };
      const readsTheCall = (written: { kind: string; text: string } = quoteFollowup) =>
        new FakeModelClient({
          router: () => routerReading({ turnKind: 'answer' }),
          specialist: (call) =>
            call.system === CALL_CHANGE_SYSTEM
              ? { work: 'same' }
              : call.system === POST_CALL_FOLLOWUP_SYSTEM
                ? written
                : call.system.includes('completed call with Ben')
                  ? reading
                  : scopingReading({ facts: [], answeredSubjects: [] }),
          composer: () => composerWrites('You are welcome.'),
        });

      // The captain, 6 Dec 2026: "Some caller may call about there quote etc so do we send a follow
      // up for other scenarios?" / "AI writes it from the full transcript and the case".
      const opensWindow = (phone: string) =>
        receiveMessage(
          t.db,
          seeded.first,
          {
            channel: 'whatsapp',
            from: phone,
            to: seeded.first.businessPhone,
            body: 'Hello, is the tap on the quote?',
            media: [],
            providerMessageId: randomUUID(),
          },
          { now: () => new Date(at.getTime() - 30_000) },
        );
      const configure = (value: Record<string, unknown>) =>
        withBusiness(t.db, seeded.first, (scope) =>
          writeSetting(scope, { key: 'comms.approved_templates', value, by: actor }),
        );

      it('sends the AI-written follow-up, never a media ask, inside the WhatsApp window', async () => {
        const { phone, jobId } = await approvedQuote();
        const call = await inbound(phone);
        await opensWindow(phone);
        const before = sent(call).length;
        await finish(call, asksAboutTheQuote);
        const model = readsTheCall();
        await workAt(after(60_000), model);
        expect(sent(call).slice(before)).toContainEqual(
          expect.objectContaining({ body: quoteFollowup.text }),
        );
        const request = model.calls.find((c) => c.system === POST_CALL_FOLLOWUP_SYSTEM)!;
        expect(JSON.parse(request.user)).toMatchObject({ transcript: asksAboutTheQuote, stage: 'quoted' });
        const held = (await file(call))!;
        expect(held.jobId).toBe(jobId);
      });

      it('sends the approved template for that kind of call when the window is shut, never the AI words', async () => {
        await configure({
          post_call_quote_v1: { id: 'HX0123456789abcdef0123456789abcdef', approved: true },
        });
        try {
          const { phone } = await approvedQuote();
          const call = await inbound(phone);
          const before = sent(call).length;
          await finish(call, asksAboutTheQuote);
          await workAt(after(60_000), readsTheCall());
          const went = sent(call).slice(before);
          expect(went).toMatchObject([{ template: { id: 'HX0123456789abcdef0123456789abcdef' } }]);
          expect(JSON.stringify(went)).not.toContain(quoteFollowup.text);
        } finally {
          await configure({});
        }
      });

      it('sends nothing outside the window until the template for that kind of call is approved', async () => {
        const { phone } = await approvedQuote();
        const call = await inbound(phone);
        const before = sent(call).length;
        await finish(call, asksAboutTheQuote);
        await workAt(after(60_000), readsTheCall());
        // The chat shown to Ben as the call rang (`call_thread`) is closed by the call-card sweep once
        // the call has ended; what is left open afterwards is any card the follow-up raised.
        await closeCallCards(t.db, seeded.first, { now: after(60_000) });
        expect(sent(call).slice(before)).toEqual([]);
      });

      it('sends nothing when the AI finds nothing left to say', async () => {
        const { phone } = await approvedQuote();
        const call = await inbound(phone);
        const before = sent(call).length;
        await finish(call, asksAboutTheQuote);
        await workAt(after(60_000), readsTheCall({ kind: 'none', text: '' }));
        expect(sent(call).slice(before)).toEqual([]);
        const held = (await file(call))!;
        expect(held.file.stage).toBe('quoted');
        expect(held.file.turns.some((turn) => turn.body === asksAboutTheQuote)).toBe(true);
      });

      it.each([
        ['a price', 'Hi Alex, the new tap is £80 on your quote.'],
        ['a photo ask', 'Hi Alex, please send a photo of the tap.'],
        ['a link', 'Hi Alex, see https://example.invalid/q for your quote.'],
      ])('drops written words that carry %s', async (_what, text) => {
        const { phone } = await approvedQuote();
        const call = await inbound(phone);
        const before = sent(call).length;
        await finish(call, asksAboutTheQuote);
        await workAt(after(60_000), readsTheCall({ kind: 'quote', text }));
        expect(sent(call).slice(before)).toEqual([]);
      });

      it('sends the photos ask when Ben asked for photos on the call', async () => {
        const { phone } = await approvedQuote();
        const call = await inbound(phone);
        const before = sent(call).length;
        await finish(call, transcript);
        await workAt(after(60_000), readsTheCall());
        expect(sent(call).slice(before)).toMatchObject([
          { template: { id: APPROVED_TEMPLATES.post_call_followup_v1!.id } },
        ]);
      });
    });
  });

  it('asks nobody for a video of a job that is already quoted', async () => {
    const first = await quotedCaller();
    const again = await inbound(first.phone);
    await finish(again, null);
    await workAt(after(TRANSCRIPT_WAIT_MS), client());
    // The one message is the first call's follow-up.
    expect(sent(again)).toHaveLength(1);
    expect((await file(again))?.file.stage).toBe('quoted');
  });

  it.each([
    ['a clear call', false, 1],
    ['a clear call from someone who has opted out, which sends nothing', true, 0],
  ] as const)('starts the reminder schedule for each follow-up that goes: %s', async (_, stopped, jobs) => {
    const call = await inbound();
    await finish(call);
    if (stopped) await optOut(call);
    await workAt(at, client());
    expect(sent(call)).toHaveLength(jobs);
    expect(await nudgeJobs((await file(call))!.file.id)).toHaveLength(jobs);
  });

  /**
   * A wordless call's request has gone, and the queue has started its schedule. With `refusal`,
   * WhatsApp turns the number down, at once or in a later report, and the request goes by text.
   */
  async function asked(refusal?: 'at once' | 'later') {
    const call = await inbound();
    await finish(call, null);
    if (refusal === 'at once') providers.messaging.failNext('whatsapp', call.phone, 63024);
    await workAt(after(TRANSCRIPT_WAIT_MS), client());
    if (refusal === 'later') {
      const [request] = await t.admin<{ delivery_id: string }>(
        'select delivery_id from turns where business_id = $1 and body = $2 and party_identifier_id in (select id from party_identifiers where business_id = $1 and party_id = $3)',
        [seeded.first.businessId, sent(call)[0]!.body, call.customer_party_id],
      );
      await deliveryReported(
        t.db,
        seeded.first,
        { deliveryId: request!.delivery_id, status: 'failed', code: 63024 },
        { providers, now: () => after(TRANSCRIPT_WAIT_MS + 60_000) },
      );
    }
    expect(sent(call).map((s) => s.channel)).toEqual(
      { 'at once': ['sms'], later: ['whatsapp', 'sms'], never: ['whatsapp'] }[refusal ?? 'never'],
    );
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
    const startQueued = (time: Date) =>
      createWorker({
        db: t.db,
        clock: () => time,
        handlers: queueHandlers({
          db: t.db,
          payments: createFakePaymentProvider(),
          leadNudges: () => nudges,
        }),
      }).runDue();
    await startQueued(after(TRANSCRIPT_WAIT_MS));
    const { file: asking, conversationId } = (await file(call))!;
    const caseFileId = asking.id;
    const started = () => schedules.filter((s) => s.caseFileId === caseFileId);
    const mine = started();
    expect(mine).toHaveLength(1);
    const model = client();
    // Past both of the schedule's delays, on a Friday afternoon.
    const later = () => after(5 * 60 * 60_000);
    const due = leadNudgeDue(
      t.db,
      seeded.first,
      () =>
        deskFor(t.db, seeded.first, {
          providers,
          now: later,
          desk: { client: model },
          leadAgent: true,
          leadNudges: nudges,
        }),
      later,
    );
    const nudge = (n: number, fromTurnId = mine[0]!.fromTurnId) =>
      due({ businessId: seeded.first.businessId, caseFileId, fromTurnId, nudge: n, workingHoursOnly: false });
    const cards = async () =>
      (await withBusiness(t.db, seeded.first, listOpenExceptions)).filter(
        (e) => e.conversationId === conversationId,
      );
    return {
      call,
      schedule: mine[0]!,
      model,
      nudge,
      caseFileId,
      cards,
      later,
      startQueued,
      started,
    };
  }

  const textReminder = APPROVED_TEMPLATES.call_request!.body.replace('{{1}}', 'there');

  // The project's limit on any ask for a photo or video: the ask, then at most one reminder.
  it('reminds a caller who never writes back once, with the approved request and no model', async () => {
    const { call, schedule, model, nudge } = await asked();
    const config = await withBusiness(t.db, seeded.first, (scope) => stateConfigFor(scope, 'chat_scoping'));
    expect(schedule.nudges).toEqual(config!.nudges);
    expect(await nudge(1)).toBe('sent');
    expect(await nudge(2)).toBe('skipped');
    expect(sent(call)).toHaveLength(2);
    for (const message of sent(call))
      expect(message).toMatchObject({
        channel: 'whatsapp',
        template: { id: APPROVED_TEMPLATES.video_request!.id },
      });
    expect(model.calls).toEqual([]);
  });

  // Intent (the captain, 1 Dec 2026): a caller whose follow-up after a call went by text gets one
  // reminder, by text, in the approved words that offer a call or take the details by reply.
  it.each(['at once', 'later'] as const)(
    'texts a caller WhatsApp turned down (%s) one reminder offering a call, with no model',
    async (refusal) => {
      const { call, model, nudge, cards } = await asked(refusal);
      const before = sent(call).length;
      expect(await nudge(1)).toBe('sent');
      expect(await nudge(2)).toBe('skipped');
      expect(sent(call).slice(before)).toMatchObject([{ channel: 'sms', body: textReminder }]);
      expect(model.calls).toEqual([]);
      expect(await cards()).toEqual([]);
    },
  );

  // Intent: a customer who asked for text only is never offered a call (`Party.prefersText`).
  it('sends no text reminder to a caller who asked for text only, and gives Ben no card', async () => {
    const { call, model, nudge, caseFileId, cards } = await asked('at once');
    await withBusiness(t.db, seeded.first, async (scope) => {
      const stored = (await loadCaseFile(scope, caseFileId))!;
      stored.file.parties[0]!.prefersText = true;
      await saveCaseFile(scope, stored, { by: actor, now: at });
    });
    expect(await nudge(1)).toBe('skipped');
    expect(sent(call)).toHaveLength(1);
    expect(model.calls).toEqual([]);
    expect(await cards()).toEqual([]);
  });

  // Intent: words Meta classes as marketing are treated as marketing, and an opt-out blocks them
  // (ruling 54); a reminder that cannot go is Ben's (the captain, 1 Dec 2026).
  it('does not text the reminder to a caller who opted out of marketing, and tells Ben', async () => {
    const { call, nudge, cards } = await asked('at once');
    const [identifier] = await t.admin<{ id: string }>(
      `select id from party_identifiers where business_id = $1 and party_id = $2 and kind = 'phone_e164'`,
      [seeded.first.businessId, call.customer_party_id],
    );
    await withBusiness(t.db, seeded.first, (scope) =>
      recordOptOut(scope, {
        identifierId: identifier!.id,
        partyId: call.customer_party_id,
        scope: 'marketing',
        by: actor,
      }),
    );
    expect(await nudge(1)).toBe('skipped');
    expect(sent(call)).toHaveLength(1);
    expect((await cards()).filter((e) => e.kind === 'held')).toHaveLength(1);
  });

  // Intent: Ben has a card for a call only when the system has no next step of its own (the
  // founder's instruction of 23 Nov 2026). The chat answers a caller who writes.
  it('asks nothing of a caller who writes while the words are awaited, and gives Ben no card', async () => {
    const call = await inbound();
    await finish(call, null);
    await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'sms',
        from: call.phone,
        to: seeded.first.businessPhone,
        body: 'I will send the video tonight.',
        providerMessageId: randomUUID(),
      },
      { now: () => after(60_000) },
    );
    const [bridge] = await t.admin<{ turn_id: string }>('select turn_id from bridge_calls where id = $1', [
      call.id,
    ]);
    expect(
      await handleCallTurn(t.db, seeded.first, bridge!.turn_id, {
        client: client(),
        providers,
        now: () => after(TRANSCRIPT_WAIT_MS),
      }),
    ).toEqual({ outcome: 'skipped', reason: 'call' });
    expect(sent(call)).toEqual([]);
    expect(await fitCards(call.id)).toEqual([]);
  });

  // Last: it leaves the business's ladder one rung down.
  it('holds the reminder for Ben when the ladder has nudges at approve', async () => {
    const { call, nudge, caseFileId } = await asked();
    await withBusiness(t.db, seeded.first, (scope) =>
      demoteAction(scope, { action: 'nudge', segment: null, by: partyActor(seeded.first.parties.owner) }),
    );
    expect(await nudge(1)).toBe('skipped');
    expect(sent(call)).toHaveLength(1);
    const stored = await withBusiness(t.db, seeded.first, (scope) => loadCaseFile(scope, caseFileId));
    // A held send names its template by purpose; the gate finds the provider's id when Ben approves it.
    expect(stored!.file.held.find((h) => h.proposal)?.proposal).toMatchObject({
      nudge: 1,
      template: { id: 'video_request' },
    });

    // Intent (the captain, 1 Dec 2026): one reminder by text, also when Ben is the one to approve it.
    const texted = await asked('at once');
    expect(await texted.nudge(1)).toBe('skipped');
    expect(sent(texted.call)).toHaveLength(1);
    const [card] = (await texted.cards()).filter((e) => e.kind === 'held');
    const by = partyActor(seeded.first.parties.operator);
    const approval = { row: card!, by, at: texted.later(), note: 'Send the reminder' };
    const approved = await sendProposedReply(t.db, seeded.first, approval, { providers, now: texted.later });
    if (approved?.outcome !== 'sent') throw new Error(`the reminder was ${approved?.outcome}`);
    expect(sent(texted.call).slice(1)).toMatchObject([{ channel: 'sms', body: textReminder }]);
    await texted.startQueued(texted.later());
    const resumed = texted.started().at(-1)!;
    expect(resumed).toMatchObject({ fromTurnId: approved.turnId, afterNudge: 1 });
    expect(await texted.nudge(2, resumed.fromTurnId)).toBe('skipped');
    expect(sent(texted.call)).toHaveLength(2);
    expect(texted.model.calls).toEqual([]);
    expect(await texted.cards()).toEqual([]);
  });
});
