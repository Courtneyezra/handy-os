/** Production call callbacks, durable queue and gate: the call-to-scoping handoff. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeModelClient, composerWrites, routerReading, scopingReading } from '@handy-os/agents/testing';
import {
  beginInboundCall,
  confirmBenCallFacts,
  noteBridgeRecording,
  onInboundDialEnded,
  readBenCalls,
  receiveMessage,
  recordCallRecording,
} from '@handy-os/comms';
import { createFakeProviders, createFakeTranscriber } from '@handy-os/comms/testing';
import { APPROVED_TEMPLATES, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { factFor, isReady, listOpenExceptions, openCaseFileOf } from '@handy-os/desk';
import { workDeskQueue } from './desk-worker';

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
    const id = randomUUID();
    await scope.tx.insert(schema.settings).values({
      id,
      businessId: scope.businessId,
      key: 'call.ben_e164',
      kind: 'value',
      value: '+441632960811',
      changedBy: actor,
    });
    await appendEvent(scope, {
      type: 'setting.changed',
      subjectId: id,
      actor,
      payload: { key: 'call.ben_e164' },
      idempotencyKey: `test:${id}`,
    });
  });
}, 120_000);
afterAll(() => t.close());
async function inbound() {
  const phone = `+447700900${phoneIndex++}`;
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
  const [bridge] = await t.admin<{ id: string; customer_party_id: string }>(
    'select id, customer_party_id from bridge_calls where business_id=$1 and parent_call_sid=$2',
    [seeded.first.businessId, callSid],
  );
  return { ...bridge!, phone, callSid, deps };
}
async function finish(call: Awaited<ReturnType<typeof inbound>>, text: string | null = transcript) {
  await onInboundDialEnded(
    t.db,
    seeded.first,
    call.id,
    'business',
    { dialStatus: 'completed', dialCallSid: null, durationSeconds: 60 },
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

describe('Ben call handoff', () => {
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
    expect(sent(call)[0]?.body).toContain('Hi Alex, good to speak just now about leaking kitchen tap');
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
    expect(sent(call)).toEqual([]);
    // Missing transcript is visible even while the original inbound queue row is settled.
    expect(
      (await withBusiness(t.db, seeded.first, listOpenExceptions)).some(
        (e) => e.kind === 'call_to_reconcile',
      ),
    ).toBe(true);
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
  it('holds uncertain or unsuitable calls for Ben without acknowledgement; a confirmed correction resumes the handoff', async () => {
    const call = await inbound();
    await finish(call);
    const model = new FakeModelClient({
      specialist: () => ({ ...reading, facts: { ...facts, fit: 'uncertain' }, fitEvidence: '' }),
    });
    await work(model);
    expect(sent(call)).toEqual([]);
    const conversationId = (await file(call))?.conversationId;
    expect(
      (await withBusiness(t.db, seeded.first, listOpenExceptions)).some(
        (e) => e.reason === 'call_fit_uncertain' && e.conversationId === conversationId,
      ),
    ).toBe(true);
    await withBusiness(t.db, seeded.first, (scope) =>
      confirmBenCallFacts(scope, call.id, facts, actor, now()),
    );
    await work(model);
    expect(sent(call)).toHaveLength(1);
    expect(
      (await withBusiness(t.db, seeded.first, listOpenExceptions)).filter(
        (e) => e.key === `call_fit:${call.id}`,
      ),
    ).toEqual([]);
  });
});
