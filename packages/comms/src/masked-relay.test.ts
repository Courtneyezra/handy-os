/**
 * A handyman's masked number (TECHNICAL-DECISIONS 10; PRD requirement 18, non-negotiable 6): Ben
 * gives each handyman one of the business's pool numbers, every job of his runs on it, and he reaches
 * customers only from the app. A customer's text to it lands on her job and he is told in his app; her
 * call rings him, then Ben. His own texts and calls to it reach nobody. Anyone with no live job with
 * him reaches Ben; so does everyone once he has left. A new handyman on a job tells its customer from
 * his own number. WhatsApp stays on the business number. Fakes only: the embedded database, invented
 * people, Ofcom drama numbers and the in-memory providers. Nothing is bought, dialled or sent.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database, type Transaction } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openEnquiryJob } from '@handy-os/desk';
import { priceTestJob } from '@handy-os/quoting/testing';
import { addIdentifier, assignRole, createParty, loadPrincipal, revokeRole } from '@handy-os/identity';
import {
  beginInboundCall,
  onBridgeWhisper,
  onInboundDialEnded,
  onAssigneeAnswered,
  onAssigneeStatus,
  placeAssignedCall,
  placeBenCall,
} from './call-bridge';
import { sendMessage, deliveryReported } from './gate';
import { closeMaskedSession, maskedSessionForJob } from './masked-sessions';
import { receiveMessage } from './inbound';
import {
  endJobMaskedSession,
  maskedUnclearBackstop,
  openJobMaskedSession,
  relayMaskedTurn,
  tellCustomerOfNewHandyman,
  USE_THE_APP_CALL_LINE,
  USE_THE_APP_LINE,
} from './masked-relay';
import { businessLines, MaskedNumberError, maskedNumberOf, setMaskedNumber } from './masked-numbers';
import { sendHandymanMessage } from './handyman-thread';
import { createFakeVoiceProvider } from './providers/voice-fakes';
import { and, eq, isNull } from 'drizzle-orm';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
import { setTestSetting } from './test-settings';
import { ensureConversation, setConversationControl } from './conversations';

const TEST = systemActor('test');
/** The business's own line, which Ben calls from: a drama-range mobile. */
const BUSINESS_LINE = '+447700900950';
/** The seeded handyman's masked number. */
const HIS = '+447700900951';
/** Spare numbers for a second handyman. */
const SPARE = ['+447700900952', '+447700900953'];
const POOL = [BUSINESS_LINE, HIS, ...SPARE];
const BEN = '+447700900992';
const BASE = 'https://api.handy.invalid';
const ORIGIN = 'https://app.handy.invalid';
const assignedVoice = createFakeVoiceProvider();

let t: TestDatabase;
let seeded: SeededBusinesses;
let providers: FakeProviders;
const now = new Date('2026-10-08T12:00:00Z');
let serial = 300;
let sessionSerial = 0;
const mobile = () => `+447700900${serial++}`;

const business = () => seeded.first;
const handyman = () => business().parties.contractor;
const inFirst = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business(), work);

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  providers = createFakeProviders();
  await setTestSetting(t.db, business(), 'call.pool_numbers', POOL, now);
  await setTestSetting(t.db, business(), 'call.ben_e164', BEN, now);
  await setTestSetting(t.db, business(), 'app.public_origin', ORIGIN, now);
  await release(business().jobId);
  await inFirst((scope) => setMaskedNumber(scope, { partyId: handyman(), maskedNumber: HIS, by: TEST }, now));
  // His WhatsApp is open, so the business's notices to him arrive there.
  await receiveMessage(
    t.db,
    business(),
    {
      channel: 'whatsapp',
      from: `whatsapp:${business().contractorPhone}`,
      to: `whatsapp:${business().businessPhone}`,
      body: 'Ready for job updates.',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => now },
  );
});
afterAll(() => t.close());

/** Put a job on a handyman as its lead, by an accepted offer when `accepted`. */
async function lead(jobId: string, contractorPartyId: string, accepted: boolean, assignedAt?: Date) {
  await inFirst(async (scope) => {
    let offerId: string | null = null;
    if (accepted) {
      await priceTestJob(scope, jobId);
      offerId = randomUUID();
      await scope.tx.insert(schema.offers).values({
        id: offerId,
        businessId: scope.businessId,
        jobId,
        contractorPartyId,
        rank: 1,
        offeredAt: now,
        response: 'accepted',
        respondedAt: now,
        expiresAt: new Date(now.getTime() + 1_800_000),
      });
      await appendEvent(scope, {
        type: 'offer.made',
        actor: TEST,
        subjectId: offerId,
        payload: { jobId, contractorPartyId, rank: 1 },
        idempotencyKey: randomUUID(),
        jobId,
      });
    }
    const id = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id,
      businessId: scope.businessId,
      jobId,
      contractorPartyId,
      role: 'lead',
      offerId,
      ...(assignedAt ? { assignedAt } : {}),
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: TEST,
      subjectId: id,
      payload: { jobId, contractorPartyId, role: 'lead' },
      idempotencyKey: `test:assignment:${id}`,
      jobId,
    });
  });
}

/** A customer with her own mobile, a job placed with a handyman, and the job's masked session. */
async function placedJob(
  options: { accepted?: boolean; partyId?: string; phone?: string; to?: string; assignedAt?: Date } = {},
) {
  const phone = options.phone ?? mobile();
  const contractor = options.to ?? handyman();
  const { partyId, jobId } = await inFirst(async (scope) => {
    const partyId =
      options.partyId ??
      (await createParty(scope, { displayName: 'Robin Ashdown', createdFrom: 'staff', by: TEST }));
    if (!options.partyId)
      await addIdentifier(scope, {
        partyId,
        address: { kind: 'phone_e164', value: phone },
        source: 'staff',
        by: TEST,
      });
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: partyId, by: TEST });
    return { partyId, jobId };
  });
  await lead(jobId, contractor, options.accepted ?? false, options.assignedAt);
  const session = await inFirst((scope) =>
    openJobMaskedSession(
      scope,
      { jobId, contractorPartyId: contractor, by: TEST },
      new Date(now.getTime() - 600_000 + sessionSerial++ * 1000),
    ),
  );
  return { partyId, phone, jobId, session: session! };
}

/** A second handyman: his own phone, a profile, the handyman's role, and one of the spare numbers. */
async function anotherHandyman(number: string | null) {
  const phone = mobile();
  const partyId = await inFirst(async (scope) => {
    const partyId = await createParty(scope, { displayName: 'Sam Penrose', createdFrom: 'staff', by: TEST });
    await addIdentifier(scope, {
      partyId,
      address: { kind: 'phone_e164', value: phone },
      source: 'staff',
      by: TEST,
    });
    await assignRole(scope, { partyId, role: 'contractor', by: TEST });
    const id = randomUUID();
    await scope.tx.insert(schema.contractorProfiles).values({
      id,
      businessId: scope.businessId,
      partyId,
      skills: ['plumbing'],
      radiusMiles: 10,
      updatedBy: TEST,
    });
    await appendEvent(scope, {
      type: 'contractor.profile_set',
      actor: TEST,
      subjectId: id,
      payload: { partyId },
      idempotencyKey: `test:profile:${id}`,
    });
    if (number) await setMaskedNumber(scope, { partyId, maskedNumber: number, by: TEST }, now);
    return partyId;
  });
  return { partyId, phone };
}

const text = (from: string, to: string, body: string, channel: 'sms' | 'whatsapp' = 'sms') =>
  receiveMessage(
    t.db,
    business(),
    { channel, from, to, body, providerMessageId: `SM${randomUUID().replace(/-/g, '')}` },
    { now: () => now },
  );

const relayJobs = (turnId: string) =>
  t.admin<{ type: string }>(`select type from queue.jobs where payload->>'turnId' = $1`, [turnId]);

const turnOf = async (turnId: string) =>
  (await t.admin<{ job_id: string | null }>(`select job_id from turns where id = $1`, [turnId]))[0]!;

const release = (jobId: string) =>
  inFirst(async (scope) => {
    const [old] = await scope.tx
      .update(schema.assignments)
      .set({ releasedAt: now, releasedReason: 'reassigned' })
      .where(
        and(
          eq(schema.assignments.businessId, scope.businessId),
          eq(schema.assignments.jobId, jobId),
          isNull(schema.assignments.releasedAt),
        ),
      )
      .returning({ id: schema.assignments.id });
    await appendEvent(scope, {
      type: 'assignment.released',
      actor: TEST,
      subjectId: old!.id,
      payload: {},
      idempotencyKey: randomUUID(),
      jobId,
    });
    await closeMaskedSession(scope, { jobId, reason: 'released', by: TEST }, now);
  });

/** One inbound call's first instruction. A leg it left ringing then rings out, so the line is free again. */
const ringing = async (from: string, to: string) => {
  const callSid = `CA${randomUUID().replace(/-/g, '')}`;
  const deps = { publicBaseUrl: BASE, now: () => now };
  const twiml = await beginInboundCall(t.db, business(), { callSid, from, to }, deps);
  const [bridge] = await t.admin<{ id: string; status: string }>(
    'select id, status from bridge_calls where parent_call_sid = $1',
    [callSid],
  );
  if (bridge?.status.startsWith('ringing_'))
    await onInboundDialEnded(
      t.db,
      business(),
      bridge.id,
      bridge.status === 'ringing_assignee' ? 'assignee' : 'business',
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 },
      deps,
    );
  return twiml;
};

describe('Ben gives a handyman one of the business’s numbers', () => {
  it('only a pool number, never another handyman’s, never someone without a profile; the record names no number', async () => {
    const other = await anotherHandyman(null);
    const refusal = (number: string | null, partyId = other.partyId) =>
      inFirst((scope) => setMaskedNumber(scope, { partyId, maskedNumber: number, by: TEST }, now)).then(
        () => null,
        (error: unknown) => (error instanceof MaskedNumberError ? error.refusal : error),
      );
    expect(await refusal('+447700900999')).toBe('not_in_pool');
    expect(await refusal(HIS)).toBe('taken');
    expect(await refusal(SPARE[0]!, business().parties.customer)).toBe('no_profile');
    expect(await refusal(SPARE[0]!)).toBeNull();
    expect(await inFirst((scope) => maskedNumberOf(scope, other.partyId))).toBe(SPARE[0]);
    // A number no handyman holds is the business's own line: Ben calls from it.
    expect(await inFirst((scope) => businessLines(scope))).toEqual([BUSINESS_LINE, SPARE[1]]);
    const events = await t.admin<{ payload: unknown }>(
      `select payload from events where type = 'contractor.masked_number_set' and party_id = $1`,
      [other.partyId],
    );
    expect(events).toEqual([{ payload: { partyId: other.partyId, assigned: true } }]);
    expect(await refusal(null)).toBeNull();
    expect(await inFirst((scope) => businessLines(scope))).toEqual([BUSINESS_LINE, ...SPARE]);
  });

  it('giving a number recovers current lead jobs, including after withdrawal', async () => {
    const other = await anotherHandyman(null);
    const live = await placedJob({ to: other.partyId, accepted: true });
    const released = await placedJob({ to: other.partyId });
    await release(released.jobId);
    const finished = await placedJob({ to: other.partyId });
    await finishJob(finished.jobId);
    for (const number of [SPARE[0]!, null, SPARE[0]!]) {
      await inFirst((scope) =>
        setMaskedNumber(scope, { partyId: other.partyId, maskedNumber: number, by: TEST }, now),
      );
      expect(await inFirst((scope) => maskedSessionForJob(scope, live.jobId, now))).toEqual(
        number ? expect.objectContaining({ poolNumber: number, contractorPartyId: other.partyId }) : null,
      );
      expect(await inFirst((scope) => maskedSessionForJob(scope, released.jobId, now))).toBeNull();
      expect(await inFirst((scope) => maskedSessionForJob(scope, finished.jobId, now))).toBeNull();
      if (number) {
        expect(await text(live.phone, number, 'Can you confirm the time?')).toMatchObject({
          outcome: 'recorded',
          masked: { from: 'customer', jobId: live.jobId },
        });
      }
    }
    await inFirst((scope) =>
      setMaskedNumber(scope, { partyId: other.partyId, maskedNumber: null, by: TEST }, now),
    );
  });

  it('Ben’s call to a new lead shows a business line, never a handyman’s number', async () => {
    await setTestSetting(t.db, business(), 'call.pool_numbers', [HIS], now);
    try {
      const voice = createFakeVoiceProvider();
      const refused = await placeBenCall(
        t.db,
        business(),
        { conversationId: business().conversationId, runId: randomUUID(), immediate: true },
        { voice, publicBaseUrl: BASE, now: () => now },
      );
      expect(refused).toMatchObject({ ok: false, reason: 'no_pool_number' });
      expect(voice.placed).toEqual([]);
    } finally {
      await setTestSetting(t.db, business(), 'call.pool_numbers', POOL, now);
    }
  });
});

describe('a job placed with a handyman runs on his number', () => {
  it('every job of his opens on the same number, which his texts and calls leave from', async () => {
    const one = await placedJob();
    const two = await placedJob();
    expect([one.session.poolNumber, two.session.poolNumber]).toEqual([HIS, HIS]);
    await Promise.all([one, two].map((job) => release(job.jobId)));
  });

  it('with no number for him opens nothing and holds the job for Ben; with no pool, nothing is masked', async () => {
    const other = await anotherHandyman(null);
    const job = await placedJob({ to: other.partyId });
    expect(job.session).toBeNull();
    expect(await t.admin('select reason from exceptions where job_id = $1', [job.jobId])).toContainEqual({
      reason: 'masked_number_missing',
    });
    const second = seeded.second;
    expect(
      await withBusiness(t.db, second, (scope) =>
        openJobMaskedSession(
          scope,
          { jobId: second.jobId, contractorPartyId: second.parties.contractor, by: TEST },
          now,
        ),
      ),
    ).toBeNull();
  });
});

describe('masked SMS needs a live session', () => {
  it.each(['no number', 'closed'] as const)(
    'refuses his SMS and lets WhatsApp go from the business number when the session is %s',
    async (state) => {
      const other = await anotherHandyman(null);
      const job = state === 'no number' ? await placedJob({ to: other.partyId }) : await placedJob();
      const contractor = state === 'no number' ? other.partyId : handyman();
      try {
        if (state === 'closed')
          await inFirst((scope) =>
            closeMaskedSession(scope, { jobId: job.jobId, reason: 'released', by: TEST }, now),
          );
        expect(await inFirst((scope) => maskedSessionForJob(scope, job.jobId, now))).toBeNull();
        const before = providers.messaging.sent.length;
        const message = {
          sender: 'contractor.message' as const,
          approver: partyActor(contractor),
          toPartyId: job.partyId,
          body: 'Running ten minutes late.',
          jobId: job.jobId,
        };
        expect(
          await sendMessage(
            t.db,
            business(),
            { ...message, channel: 'sms', idempotencyKey: randomUUID() },
            { providers, now: () => now },
          ),
        ).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
        expect(providers.messaging.sent.length).toBe(before);
        await text(`whatsapp:${job.phone}`, `whatsapp:${business().businessPhone}`, 'Hello', 'whatsapp');
        const sent = await sendMessage(
          t.db,
          business(),
          { ...message, channel: 'whatsapp', idempotencyKey: randomUUID() },
          { providers, now: () => now },
        );
        expect(sent.outcome).toBe('sent');
        if (sent.outcome !== 'sent') throw new Error('expected WhatsApp');
        expect(
          await deliveryReported(
            t.db,
            business(),
            { deliveryId: sent.deliveryId!, status: 'failed', code: 63003 },
            { providers, now: () => now },
          ),
        ).toMatchObject({ outcome: 'failed' });
        // WhatsApp stays on the business number, and a failure does not fall back to SMS without his number.
        expect(
          providers.messaging.sent
            .slice(before)
            .every((wire) => wire.channel === 'whatsapp' && wire.from === business().businessPhone),
        ).toBe(true);
      } finally {
        await inFirst((scope) =>
          closeMaskedSession(scope, { jobId: job.jobId, reason: 'released', by: TEST }, now),
        );
      }
    },
  );

  it('sends the line about his number only by SMS, from it, to him', async () => {
    const job = await placedJob();
    const line = (toPartyId: string, channel: 'sms' | 'whatsapp') =>
      sendMessage(
        t.db,
        business(),
        {
          sender: 'system.masked_relay',
          approver: systemActor('masked_relay'),
          toPartyId,
          channel,
          body: `${USE_THE_APP_LINE} ${ORIGIN}/work`,
          jobId: job.jobId,
          idempotencyKey: randomUUID(),
        },
        { providers, now: () => now },
      );
    expect(await line(handyman(), 'whatsapp')).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
    expect(await line(job.partyId, 'sms')).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
    expect(await line(handyman(), 'sms')).toMatchObject({ outcome: 'sent' });
    expect(providers.messaging.sent.at(-1)).toMatchObject({ to: business().contractorPhone, from: HIS });
    await release(job.jobId);
  });
});

describe('a text to his number (PRD requirement 18)', () => {
  it('from his customer is on her job, and he is told in his app with a link, never her words or her number', async () => {
    const job = await placedJob();
    const received = await text(job.phone, HIS, 'Is it fine to park on the drive tomorrow?');
    expect(received).toMatchObject({ outcome: 'recorded', masked: { jobId: job.jobId, from: 'customer' } });
    if (received.outcome !== 'recorded') return;
    expect(await turnOf(received.turnId)).toEqual({ job_id: job.jobId });
    expect(await relayJobs(received.turnId)).toEqual([{ type: 'masked.relay' }]);
    const before = providers.messaging.sent.length;
    const result = await relayMaskedTurn(t.db, business(), received.turnId, { providers, now: () => now });
    expect(result).toMatchObject({ outcome: 'notified', send: { outcome: 'sent' } });
    const [notice, ...rest] = providers.messaging.sent.slice(before);
    expect(rest).toEqual([]);
    expect(notice).toMatchObject({
      to: business().contractorPhone,
      channel: 'whatsapp',
      from: business().businessPhone,
    });
    expect(notice!.body).toContain(`${ORIGIN}/jobs/${job.jobId}/messages`);
    expect(notice!.body).not.toContain('park');
    expect(notice!.body.replace(/\D/g, '')).not.toContain(job.phone.slice(-10));
    // Once: the same turn again sends nothing more.
    await relayMaskedTurn(t.db, business(), received.turnId, { providers, now: () => now });
    expect(providers.messaging.sent.length).toBe(before + 1);
    await release(job.jobId);
  });

  it('from the handyman’s own phone reaches nobody, is kept, and he is told once from his number to use the app', async () => {
    const job = await placedJob();
    const received = await text(
      business().contractorPhone,
      HIS,
      'Yes, see you at nine. Ring me on 07700 900100.',
    );
    expect(received).toMatchObject({ outcome: 'recorded', masked: { jobId: job.jobId, from: 'handyman' } });
    if (received.outcome !== 'recorded') return;
    const before = providers.messaging.sent.length;
    const result = await relayMaskedTurn(t.db, business(), received.turnId, { providers, now: () => now });
    expect(result).toMatchObject({ outcome: 'redirected', send: { outcome: 'sent' } });
    const wires = providers.messaging.sent.slice(before);
    expect(wires).toEqual([
      expect.objectContaining({
        to: business().contractorPhone,
        from: HIS,
        channel: 'sms',
        body: `${USE_THE_APP_LINE} ${ORIGIN}/jobs/${job.jobId}/messages`,
      }),
    ]);
    expect(wires.some((wire) => wire.to === job.phone)).toBe(false);
    await relayMaskedTurn(t.db, business(), received.turnId, { providers, now: () => now });
    expect(providers.messaging.sent.length).toBe(before + 1);
    await release(job.jobId);
  });

  it('from him with several live jobs links to his work, not to a guessed job', async () => {
    const one = await placedJob();
    const two = await placedJob();
    const received = await text(business().contractorPhone, HIS, 'On my way.');
    if (received.outcome !== 'recorded') throw new Error(received.outcome);
    expect(received.masked).toEqual({ jobId: null, from: 'handyman' });
    const before = providers.messaging.sent.length;
    await relayMaskedTurn(t.db, business(), received.turnId, { providers, now: () => now });
    expect(providers.messaging.sent.slice(before)).toEqual([
      expect.objectContaining({ body: `${USE_THE_APP_LINE} ${ORIGIN}/work` }),
    ]);
    await Promise.all([one, two].map((job) => release(job.jobId)));
  });

  it('from a customer with two live jobs with him lands on the newest, he is told so, and Ben is shown only at the backstop', async () => {
    const first = await placedJob();
    const second = await placedJob({ partyId: first.partyId, phone: first.phone });
    const received = await text(first.phone, HIS, 'About the job.');
    if (received.outcome !== 'recorded') throw new Error(received.outcome);
    expect(received.masked).toEqual({ jobId: second.jobId, from: 'customer' });
    // His first (the founder’s decision of 18 Nov 2026): no card yet, and the backstop is on the clock two working hours on.
    const cards = () =>
      t.admin<{ reason: string }>('select reason from exceptions where job_id = $1 and resolved_at is null', [
        second.jobId,
      ]);
    expect(await cards()).not.toContainEqual({ reason: 'masked_job_unclear' });
    const [backstop] = await t.admin<{ payload: Record<string, string>; run_at: Date }>(
      "select payload, run_at from queue.jobs where type = 'handyman.backstop' and payload->>'subjectId' = $1",
      [received.turnId],
    );
    expect(backstop?.payload).toEqual({
      jobId: second.jobId,
      reason: 'masked_job_unclear',
      subjectId: received.turnId,
    });
    expect(new Date(backstop!.run_at)).toEqual(new Date(now.getTime() + 120 * 60_000));
    // His relay says it is on the newest of the two, with a link to its messages.
    const before = providers.messaging.sent.length;
    expect(
      await relayMaskedTurn(t.db, business(), received.turnId, { providers, now: () => now }),
    ).toMatchObject({ outcome: 'notified', send: { outcome: 'sent' } });
    const [notice] = providers.messaging.sent.slice(before);
    expect(notice?.body).toContain('They have two jobs with you, so it is on the newest one.');
    expect(notice?.body).toContain(`${ORIGIN}/jobs/${second.jobId}/messages`);
    // Unanswered at the backstop: Ben is shown it.
    const due = new Date(now.getTime() + 120 * 60_000);
    expect(
      await inFirst((scope) =>
        maskedUnclearBackstop(scope, { turnId: received.turnId, jobId: second.jobId }, due),
      ),
    ).toBe('raised');
    expect(await cards()).toContainEqual({ reason: 'masked_job_unclear' });
    await Promise.all([first, second].map((job) => release(job.jobId)));
  });

  it('from a customer with two live jobs he answers in time reaches Ben not at all', async () => {
    const first = await placedJob();
    const second = await placedJob({ partyId: first.partyId, phone: first.phone });
    const received = await text(first.phone, HIS, 'Which day is it again?');
    if (received.outcome !== 'recorded') throw new Error(received.outcome);
    const answered = await sendHandymanMessage(
      t.db,
      business(),
      {
        jobId: second.jobId,
        contractorPartyId: handyman(),
        text: 'Which door should I use?',
        idempotencyKey: randomUUID(),
      },
      { providers, now: () => new Date(now.getTime() + 60_000) },
    );
    expect([answered.outcome, 'explanations' in answered ? answered.explanations : []]).toEqual(['sent', []]);
    expect(
      await inFirst((scope) =>
        maskedUnclearBackstop(
          scope,
          { turnId: received.turnId, jobId: second.jobId },
          new Date(now.getTime() + 120 * 60_000),
        ),
      ),
    ).toBe('answered');
    expect(
      await t.admin("select id from exceptions where job_id = $1 and reason = 'masked_job_unclear'", [
        second.jobId,
      ]),
    ).toEqual([]);
    await Promise.all([first, second].map((job) => release(job.jobId)));
  });

  it('saying STOP is the customer’s own opt-out, logged on her contact, and is not passed on', async () => {
    const job = await placedJob();
    const received = await text(job.phone, HIS, 'STOP');
    expect(received).toMatchObject({ outcome: 'recorded', optOut: expect.any(String) });
    if (received.outcome !== 'recorded') return;
    expect(await relayJobs(received.turnId)).toEqual([]);
    const consent = await t.admin<{ kind: string; turn: string }>(
      `select kind, recorded_from_turn_id as turn from consents where recorded_from_turn_id = $1`,
      [received.turnId],
    );
    expect(consent).toEqual([{ kind: 'opt_out', turn: received.turnId }]);
    await release(job.jobId);
  });

  it('from someone with no live job with him is the business’s, and reaches nobody through his number', async () => {
    const job = await placedJob();
    const received = await text(mobile(), HIS, 'Hello, is this the plumber from last spring?');
    expect(received).toMatchObject({ outcome: 'recorded' });
    if (received.outcome !== 'recorded') return;
    expect(received.masked).toBeUndefined();
    expect(await turnOf(received.turnId)).toEqual({ job_id: null });
    expect(await relayJobs(received.turnId)).toEqual([]);
    await release(job.jobId);
  });

  it('by WhatsApp is refused: his number carries SMS and calls only', async () => {
    expect(await text(`whatsapp:${mobile()}`, `whatsapp:${HIS}`, 'Hello', 'whatsapp')).toEqual({
      outcome: 'refused',
      reason: 'not_our_address',
    });
  });

  it('after he has left, or Ben took the number back, is the business’s: nothing reaches him', async () => {
    const other = await anotherHandyman(SPARE[1]!);
    const job = await placedJob({ to: other.partyId });
    expect(job.session.poolNumber).toBe(SPARE[1]);
    await inFirst((scope) => revokeRole(scope, { partyId: other.partyId, role: 'contractor', by: TEST }));
    const fromHer = await text(job.phone, SPARE[1]!, 'Are you still coming?');
    const fromHim = await text(other.phone, SPARE[1]!, 'I am done with this job.');
    for (const received of [fromHer, fromHim]) {
      if (received.outcome !== 'recorded') throw new Error(received.outcome);
      expect(received.masked).toBeUndefined();
      expect(await relayJobs(received.turnId)).toEqual([]);
    }
    expect(await ringing(job.phone, SPARE[1]!)).not.toContain(other.phone);
    // Ben takes the number back: his sessions close, and the number is a business line again.
    await inFirst((scope) =>
      setMaskedNumber(scope, { partyId: other.partyId, maskedNumber: null, by: TEST }, now),
    );
    expect(await inFirst((scope) => maskedSessionForJob(scope, job.jobId, now))).toBeNull();
    expect(await inFirst((scope) => businessLines(scope))).toContain(SPARE[1]);
  });
});

describe('a call to his number (PRD requirement 18)', () => {
  it.each([false, true])(
    'rings him with the job screen and nobody after him, and records the job; finished in grace: %s',
    async (finished) => {
      const job = await placedJob({ accepted: true });
      if (finished) await finishJob(job.jobId);
      const callSid = `CA${randomUUID().replace(/-/g, '')}`;
      const deps = { publicBaseUrl: BASE, now: () => now };
      const twiml = await beginInboundCall(t.db, business(), { callSid, from: job.phone, to: HIS }, deps);
      expect(twiml).toContain(`>${business().contractorPhone}</Number>`);
      expect(twiml).toContain('record="record-from-answer-dual"');
      expect(twiml).not.toContain(job.phone);
      const [bridge] = await t.admin<{ id: string; job_id: string; contractor_party_id: string }>(
        'select id, job_id, contractor_party_id from bridge_calls where parent_call_sid = $1',
        [callSid],
      );
      expect(bridge).toMatchObject({ job_id: job.jobId, contractor_party_id: handyman() });
      const [title] = await t.admin<{ title: string }>(
        'select o.title from jobs j join objectives o on o.id = j.objective_id where j.id = $1',
        [job.jobId],
      );
      expect((await onBridgeWhisper(t.db, business(), bridge!.id, deps)).toLowerCase()).toContain(
        title!.title.trim().slice(0, 60).toLowerCase(),
      );
      const ended = { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 };
      // He does not take it: the call ends with him, and the office is told by a push alert.
      const afterHim = await onInboundDialEnded(t.db, business(), bridge!.id, 'assignee', ended, deps);
      expect(afterHim).not.toContain('<Dial');
      expect(afterHim).not.toContain(BEN);
      expect(
        await t.admin(`select 1 from queue.jobs where dedupe_key = $1`, [
          `call.alert:${bridge!.id}:handyman_missed`,
        ]),
      ).toHaveLength(1);
      await release(job.jobId);
    },
  );

  it('from the handyman’s own phone rings nobody: he is told to ring from the app', async () => {
    const job = await placedJob({ accepted: true });
    const twiml = await ringing(business().contractorPhone, HIS);
    expect(twiml).toContain(USE_THE_APP_CALL_LINE);
    expect(twiml).not.toContain('<Dial');
    await release(job.jobId);
  });

  it('from someone with no live job with him rings Ben, not him', async () => {
    const job = await placedJob({ accepted: true });
    const twiml = await ringing(mobile(), HIS);
    expect(twiml).not.toContain(business().contractorPhone);
    expect(twiml).toContain(BEN);
    await release(job.jobId);
  });
});

describe('assigned calls need their live session', () => {
  it('refuses his app call and thread SMS without a number, and her callback to the business line rings Ben', async () => {
    const other = await anotherHandyman(null);
    const job = await placedJob({ to: other.partyId, accepted: true });
    const voice = createFakeVoiceProvider();
    const principal = (await inFirst((scope) => loadPrincipal(scope, other.partyId)))!;
    const deps = { voice, publicBaseUrl: BASE, now: () => now };
    expect(await placeAssignedCall(t.db, principal, { jobId: job.jobId }, deps)).toMatchObject({
      ok: false,
      reason: 'no_pool_number',
    });
    expect(voice.placed).toEqual([]);
    expect(
      await sendHandymanMessage(
        t.db,
        business(),
        {
          jobId: job.jobId,
          contractorPartyId: other.partyId,
          text: 'On my way.',
          idempotencyKey: randomUUID(),
        },
        { providers, now: () => now },
      ),
    ).toMatchObject({ outcome: 'blocked' });
    const callback = await ringing(job.phone, BUSINESS_LINE);
    expect(callback).not.toContain(other.phone);
    expect(callback).toContain(BEN);
  });

  it('places his app call from his number: his phone first, then hers', async () => {
    const job = await placedJob();
    const principal = (await inFirst((scope) => loadPrincipal(scope, handyman())))!;
    const deps = { voice: assignedVoice, publicBaseUrl: BASE, now: () => now };
    const before = assignedVoice.placed.length;
    const call = await placeAssignedCall(t.db, principal, { jobId: job.jobId }, deps);
    if (!call.ok) throw new Error(`call refused: ${call.reason}`);
    expect(assignedVoice.placed.slice(before)).toEqual([
      expect.objectContaining({ from: HIS, to: business().contractorPhone }),
    ]);
    const dial = await onAssigneeAnswered(
      t.db,
      business(),
      call.bridgeId,
      { answeredBy: 'human', callSid: null },
      deps,
    );
    expect(dial).toContain(`callerId="${HIS}"`);
    expect(dial).toContain(job.phone);
    expect(dial).not.toContain(business().contractorPhone);
    await onAssigneeStatus(
      t.db,
      business(),
      call.bridgeId,
      { callStatus: 'completed', callSid: null, durationSeconds: null },
      deps,
    );
    await release(job.jobId);
  });

  it.each([false, true])(
    'refuses the customer dial after the session ends, repeated callback: %s',
    async (retry) => {
      const job = await placedJob();
      const principal = (await inFirst((scope) => loadPrincipal(scope, handyman())))!;
      const deps = { voice: assignedVoice, publicBaseUrl: BASE, now: () => now };
      const call = await placeAssignedCall(t.db, principal, { jobId: job.jobId }, deps);
      if (!call.ok) throw new Error(`call refused: ${call.reason}`);
      const answer = { answeredBy: 'human', callSid: null };
      if (retry)
        expect(await onAssigneeAnswered(t.db, business(), call.bridgeId, answer, deps)).toContain('<Dial');
      await inFirst((scope) =>
        closeMaskedSession(scope, { jobId: job.jobId, reason: 'released', by: TEST }, now),
      );
      expect(await onAssigneeAnswered(t.db, business(), call.bridgeId, answer, deps)).toContain('<Hangup/>');
      await onAssigneeStatus(
        t.db,
        business(),
        call.bridgeId,
        { callStatus: 'completed', callSid: null, durationSeconds: null },
        deps,
      );
    },
  );
});

describe('a job reassigned to another handyman', () => {
  it('tells its customer once, from the new handyman’s number, and her next text reaches him, not the old one', async () => {
    const job = await placedJob();
    const next = await anotherHandyman(SPARE[0]!);
    await release(job.jobId);
    await lead(job.jobId, next.partyId, false);
    const session = await inFirst((scope) =>
      openJobMaskedSession(scope, { jobId: job.jobId, contractorPartyId: next.partyId, by: TEST }, now),
    );
    expect(session?.poolNumber).toBe(SPARE[0]);
    const [queued] = await t.admin<{ assignment: string }>(
      `select payload->>'assignmentId' as assignment from queue.jobs where type = 'masked.reassigned' and business_id = $1`,
      [business().businessId],
    );
    const before = providers.messaging.sent.length;
    const told = await tellCustomerOfNewHandyman(t.db, business(), queued!.assignment, {
      providers,
      now: () => now,
    });
    expect(told).toMatchObject({ outcome: 'sent' });
    expect(providers.messaging.sent.slice(before)).toEqual([
      expect.objectContaining({
        to: job.phone,
        from: SPARE[0],
        channel: 'sms',
        body: expect.stringMatching(/is now with Sam, who will be in touch\./),
      }),
    ]);
    await tellCustomerOfNewHandyman(t.db, business(), queued!.assignment, { providers, now: () => now });
    expect(providers.messaging.sent.length).toBe(before + 1);
    // The old handyman's number is no longer hers to reach him on; the new one is.
    const toOld = await text(job.phone, HIS, 'Hello?');
    const toNew = await text(job.phone, SPARE[0]!, 'Hello?');
    if (toOld.outcome !== 'recorded' || toNew.outcome !== 'recorded') throw new Error('expected texts');
    expect(toOld.masked).toBeUndefined();
    expect(toNew.masked).toEqual({ jobId: job.jobId, from: 'customer' });
    await inFirst((scope) =>
      setMaskedNumber(scope, { partyId: next.partyId, maskedNumber: null, by: TEST }, now),
    );
  });

  it('does not tell the former handyman of her text when the job moves on mid-notice', async () => {
    const job = await placedJob();
    const incoming = await text(job.phone, HIS, 'Please use the side entrance.');
    if (incoming.outcome !== 'recorded') throw new Error('expected inbound');
    const before = providers.messaging.sent.length;
    const db = afterTransaction(1, () => release(job.jobId));
    const result = await relayMaskedTurn(db, business(), incoming.turnId, { providers, now: () => now });
    expect(result).toMatchObject({ outcome: 'notified', send: { outcome: 'skipped', reason: 'no_job' } });
    expect(providers.messaging.sent.length).toBe(before);
  });
});

const afterTransaction = (number: number, change: () => Promise<void>): Database => {
  let count = 0;
  return new Proxy(t.db, {
    get(db, key) {
      if (key !== 'transaction') {
        const value: unknown = Reflect.get(db, key);
        return typeof value === 'function' ? value.bind(db) : value;
      }
      return async (work: (tx: Transaction) => Promise<unknown>) => {
        const current = ++count;
        const result = await db.transaction(work);
        if (current === number) await change();
        return result;
      };
    },
  });
};

async function finishJob(jobId: string) {
  await inFirst(async (scope) => {
    const [job] = await scope.tx
      .select({ stage: schema.jobs.stage })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'done', closedAt: now })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: TEST,
      subjectId: jobId,
      payload: { from: job!.stage, to: 'done' },
      idempotencyKey: randomUUID(),
      jobId,
    });
    await endJobMaskedSession(scope, { jobId, by: TEST }, now);
  });
}

describe('when the job is over', () => {
  it('a text during grace stays on the finished job and notifies him in his app', async () => {
    const job = await placedJob({ accepted: true });
    await finishJob(job.jobId);
    const received = await text(job.phone, HIS, 'Thank you. Could you check the repair?');
    expect(received).toMatchObject({ outcome: 'recorded', masked: { jobId: job.jobId, from: 'customer' } });
    if (received.outcome !== 'recorded') throw new Error('expected recorded text');
    expect(await turnOf(received.turnId)).toEqual({ job_id: job.jobId });
    const before = providers.messaging.sent.length;
    expect(
      await relayMaskedTurn(t.db, business(), received.turnId, { providers, now: () => now }),
    ).toMatchObject({ outcome: 'notified', send: { outcome: 'sent' } });
    expect(providers.messaging.sent.slice(before)).toEqual([
      expect.objectContaining({
        to: business().contractorPhone,
        body: expect.stringContaining(`/jobs/${job.jobId}/messages`),
      }),
    ]);
    await release(job.jobId);
  });

  it('after grace rings Ben and records the most recent job with the called handyman', async () => {
    const older = await placedJob({ accepted: true });
    await finishJob(older.jobId);
    const latest = await placedJob({ accepted: true, partyId: older.partyId, phone: older.phone });
    await finishJob(latest.jobId);
    const later = new Date(now.getTime() + 15 * 86_400_000);
    const callSid = `CA${randomUUID().replace(/-/g, '')}`;
    const twiml = await beginInboundCall(
      t.db,
      business(),
      { callSid, from: latest.phone, to: HIS },
      {
        publicBaseUrl: BASE,
        now: () => later,
      },
    );
    expect(twiml).toContain(BEN);
    expect(twiml).not.toContain(business().contractorPhone);
    expect(
      await t.admin('select job_id, contractor_party_id from bridge_calls where parent_call_sid = $1', [
        callSid,
      ]),
    ).toEqual([{ job_id: latest.jobId, contractor_party_id: null }]);
    await release(older.jobId);
    await release(latest.jobId);
  });

  it('the number reaches him for the business’s grace, then stops', async () => {
    const job = await placedJob();
    await setTestSetting(t.db, business(), 'call.masked_grace_days', 2, now);
    const ended = await inFirst((scope) => endJobMaskedSession(scope, { jobId: job.jobId, by: TEST }, now));
    expect(ended?.expiresAt?.getTime()).toBe(now.getTime() + 2 * 86_400_000);
    const later = new Date(now.getTime() + 3 * 86_400_000);
    expect(await inFirst((scope) => maskedSessionForJob(scope, job.jobId, later))).toBeNull();
    await setTestSetting(t.db, business(), 'call.masked_grace_days', 14, now);
  });
});

describe('recovering jobs when a handyman gets a number', () => {
  it('queues and sends the existing handover when a reassigned job first gets its new handyman’s number', async () => {
    const job = await placedJob();
    const next = await anotherHandyman(null);
    await release(job.jobId);
    await lead(job.jobId, next.partyId, false);
    expect(
      await inFirst((scope) =>
        openJobMaskedSession(scope, { jobId: job.jobId, contractorPartyId: next.partyId, by: TEST }, now),
      ),
    ).toBeNull();
    await inFirst((scope) =>
      setMaskedNumber(scope, { partyId: next.partyId, maskedNumber: SPARE[0]!, by: TEST }, now),
    );
    const queued = await t.admin<{ assignment: string }>(
      `select q.payload->>'assignmentId' as assignment from queue.jobs q join assignments a on a.id = (q.payload->>'assignmentId')::uuid and a.business_id = q.business_id where q.type = 'masked.reassigned' and a.job_id = $1`,
      [job.jobId],
    );
    expect(queued).toHaveLength(1);
    const before = providers.messaging.sent.length;
    expect(
      await tellCustomerOfNewHandyman(t.db, business(), queued[0]!.assignment, { providers, now: () => now }),
    ).toMatchObject({ outcome: 'sent' });
    expect(providers.messaging.sent.slice(before)).toEqual([
      expect.objectContaining({
        to: job.phone,
        from: SPARE[0],
        body: expect.stringContaining('is now with Sam'),
      }),
    ]);
    await inFirst((scope) =>
      setMaskedNumber(scope, { partyId: next.partyId, maskedNumber: null, by: TEST }, now),
    );
  });

  it('recovers assignment chronology for texts and calls, including after withdrawing the number', async () => {
    const next = await anotherHandyman(null);
    const olderAt = new Date(now.getTime() - 120_000);
    const newerAt = new Date(now.getTime() - 60_000);
    const older = await placedJob({ to: next.partyId, accepted: true, assignedAt: olderAt });
    const newer = await placedJob({
      to: next.partyId,
      accepted: true,
      partyId: older.partyId,
      phone: older.phone,
      assignedAt: newerAt,
    });
    for (let round = 0; round < 2; round++) {
      await inFirst((scope) =>
        setMaskedNumber(scope, { partyId: next.partyId, maskedNumber: SPARE[0]!, by: TEST }, now),
      );
      expect(
        await t.admin(
          'select job_id, opened_at from masked_sessions where contractor_party_id = $1 and state = $2 order by opened_at',
          [next.partyId, 'open'],
        ),
      ).toEqual([
        { job_id: older.jobId, opened_at: olderAt },
        { job_id: newer.jobId, opened_at: newerAt },
      ]);
      expect(await text(older.phone, SPARE[0]!, 'About the latest job.')).toMatchObject({
        outcome: 'recorded',
        masked: { from: 'customer', jobId: newer.jobId },
      });
      const callSid = `CA${randomUUID().replace(/-/g, '')}`;
      const deps = { publicBaseUrl: BASE, now: () => now };
      expect(
        await beginInboundCall(t.db, business(), { callSid, from: older.phone, to: SPARE[0]! }, deps),
      ).toContain(next.phone);
      const [bridge] = await t.admin<{ id: string; job_id: string }>(
        'select id, job_id from bridge_calls where parent_call_sid = $1',
        [callSid],
      );
      expect(bridge!.job_id).toBe(newer.jobId);
      const ended = { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 };
      await onInboundDialEnded(t.db, business(), bridge!.id, 'assignee', ended, deps);
      await onInboundDialEnded(t.db, business(), bridge!.id, 'business', ended, deps);
      await inFirst((scope) =>
        setMaskedNumber(scope, { partyId: next.partyId, maskedNumber: null, by: TEST }, now),
      );
    }
  });
});

describe('masked notices recheck authority at delivery', () => {
  it.each(['assignment', 'number'] as const)(
    'does not deliver a prepared handover after its %s changes',
    async (change) => {
      const job = await placedJob();
      const next = await anotherHandyman(SPARE[0]!);
      await release(job.jobId);
      await lead(job.jobId, next.partyId, false);
      await inFirst((scope) =>
        openJobMaskedSession(scope, { jobId: job.jobId, contractorPartyId: next.partyId, by: TEST }, now),
      );
      const [assignment] = await t.admin<{ id: string }>(
        'select id from assignments where job_id = $1 and released_at is null',
        [job.jobId],
      );
      let replacement: string | null = null;
      const db = afterTransaction(2, async () => {
        if (change === 'number') {
          await inFirst((scope) =>
            setMaskedNumber(scope, { partyId: next.partyId, maskedNumber: SPARE[1]!, by: TEST }, now),
          );
        } else {
          const other = await anotherHandyman(SPARE[1]!);
          replacement = other.partyId;
          await release(job.jobId);
          await lead(job.jobId, other.partyId, false);
          await inFirst((scope) =>
            openJobMaskedSession(
              scope,
              { jobId: job.jobId, contractorPartyId: other.partyId, by: TEST },
              now,
            ),
          );
        }
      });
      const before = providers.messaging.sent.length;
      expect(
        await tellCustomerOfNewHandyman(db, business(), assignment!.id, { providers, now: () => now }),
      ).toEqual({ outcome: 'skipped', reason: 'not_current' });
      expect(providers.messaging.sent.length).toBe(before);
      for (const partyId of [next.partyId, ...(replacement ? [replacement] : [])]) {
        await inFirst((scope) => setMaskedNumber(scope, { partyId, maskedNumber: null, by: TEST }, now));
      }
    },
  );

  it.each(['role', 'session', 'hold'] as const)(
    'does not deliver a customer-message notice after its %s authority changes',
    async (change) => {
      const next = await anotherHandyman(SPARE[0]!);
      const job = await placedJob({ to: next.partyId });
      await text(
        `whatsapp:${next.phone}`,
        `whatsapp:${business().businessPhone}`,
        'Ready for messages.',
        'whatsapp',
      );
      const incoming = await text(job.phone, SPARE[0]!, 'Please check the repair.');
      if (incoming.outcome !== 'recorded') throw new Error('expected recorded message');
      const db = afterTransaction(3, async () => {
        if (change === 'role') {
          await inFirst((scope) =>
            revokeRole(scope, { partyId: next.partyId, role: 'contractor', by: TEST }),
          );
        } else if (change === 'session') {
          await release(job.jobId);
          await lead(job.jobId, handyman(), false);
          await inFirst((scope) =>
            openJobMaskedSession(scope, { jobId: job.jobId, contractorPartyId: handyman(), by: TEST }, now),
          );
        } else {
          await inFirst(async (scope) => {
            const conversation = await ensureConversation(scope, job.partyId, TEST);
            await setConversationControl(scope, {
              conversationId: conversation.conversationId,
              control: 'human',
              by: partyActor(business().parties.operator),
              at: now,
              jobId: job.jobId,
            });
          });
        }
      });
      const before = providers.messaging.sent.length;
      expect(await relayMaskedTurn(db, business(), incoming.turnId, { providers, now: () => now })).toEqual({
        outcome: 'skipped',
        reason: 'not_current',
      });
      expect(providers.messaging.sent.length).toBe(before);
      await release(job.jobId);
      await inFirst((scope) =>
        setMaskedNumber(scope, { partyId: next.partyId, maskedNumber: null, by: TEST }, now),
      );
    },
  );
});
