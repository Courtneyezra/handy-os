import { customerInputSequence } from '@handy-os/comms';
/** D1/W4/W5: real worker, durable records and authenticated public desk; all outcomes simulated. */
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createApp } from '@handy-os/api';
import { FakeModelClient, composerWrites, routerReading, classifiedSource } from '@handy-os/agents/testing';
import { COMMUNICATION_SYSTEM } from '@handy-os/agents';
import {
  deliveryReported,
  receiveMessage,
  sendMessage,
  setConversationControl,
  conversationControl,
} from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  ExceptionsView,
  partyActor,
  systemActor,
  type QueueJobPayload,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, failure, seedTestBusinesses, type SeededBusiness } from '@handy-os/db/testing';
import {
  eraseCommunicationRecoveryDiagnostic,
  loadCaseFile,
  openCaseFileOf,
  raiseCommunicationRecovery,
  raiseInboundRecovery,
  reassignException,
  releaseItem,
  saveCaseFile,
} from '@handy-os/desk';
import { createFakePaymentProvider } from '@handy-os/money';
import { createStubAuthProvider, recordOptOut } from '@handy-os/identity';
import {
  DESK_PASS_LEASE_MS,
  MAX_ATTEMPTS,
  RETRY_BASE_MS,
  runDeskQueue,
  workDeskQueue,
  createWorker,
  queueHandlers,
} from '@handy-os/worker';

const T0 = new Date('2026-10-15T10:00:00Z');
const BY = systemActor('recovery-test');
let t: Awaited<ReturnType<typeof createTestDatabase>>;
let business: SeededBusiness;
let other: SeededBusiness;
let at = T0;
let serial = 901;
let app: ReturnType<typeof createApp>;
const providers = createFakeProviders();
beforeAll(async () => {
  const blocked = () => {
    throw new Error('RECOVERY_TEST_EXTERNAL_TRANSPORT_BLOCKED');
  };
  vi.stubGlobal('fetch', blocked);
  vi.spyOn(http, 'request').mockImplementation(blocked);
  vi.spyOn(http, 'get').mockImplementation(blocked);
  vi.spyOn(https, 'request').mockImplementation(blocked);
  vi.spyOn(https, 'get').mockImplementation(blocked);
  vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(blocked);
  vi.spyOn(tls, 'connect').mockImplementation(blocked);
  t = await createTestDatabase();
  ({ first: business, second: other } = await seedTestBusinesses(t.db));
  app = createApp({
    auth: {
      db: t.db,
      clerkWebhookSigningSecret: null,
      now: () => at,
      provider: createStubAuthProvider({
        operator: {
          provider: 'clerk',
          subject: business.operatorLogin.subject,
          expiresAt: new Date('2026-10-20T00:00:00Z'),
        },
      }),
    },
  });
});
afterAll(async () => {
  await t?.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** An unsure stop that also asks us to delete their data: the one unsure reading with a review card. */
const ERASE_AND_STOP = 'Please stop all contact and delete everything you hold about me.';

async function inbound(body: string, channel: 'whatsapp' | 'sms' = 'whatsapp') {
  const phone = `+447700900${serial++}`;
  const result = await receiveMessage(
    t.db,
    business,
    {
      channel,
      from: phone,
      to: business.businessPhone,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => at },
  );
  if (result.outcome !== 'recorded') throw new Error(result.outcome);
  return { ...result, phone };
}
function request(path: string, body?: unknown, inBusiness = business) {
  return app.request(`https://api.example.invalid${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      authorization: 'Bearer operator',
      [BUSINESS_HEADER]: inBusiness.businessId,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
async function cards(conversationId: string, inBusiness = business) {
  const response = await request(API_ROUTES.deskExceptions.path, undefined, inBusiness);
  expect(response.status).toBe(200);
  return ExceptionsView.parse(await response.json()).items.filter(
    (item): item is Extract<typeof item, { kind: 'held' }> =>
      item.kind === 'held' && item.recovery?.conversationId === conversationId,
  );
}
/**
 * The founder's decision of 18 Nov 2026: a turn that ran out of attempts is not Ben's at once. The
 * holding line and the page go now, and the queue raises his card two hours on if the customer is
 * still unanswered. This runs that queued job at its own time, as the worker does.
 */
async function recoveryComesDue(turnId: string) {
  const [due] = await t.admin<{ payload: QueueJobPayload<'desk.inbound_recovery_due'>; run_at: Date }>(
    "select payload, run_at from queue.jobs where business_id=$1 and type='desk.inbound_recovery_due' and payload->>'turnId'=$2",
    [business.businessId, turnId],
  );
  if (!due) throw new Error('no recovery is queued for the turn');
  at = new Date(due.run_at);
  const handlers = queueHandlers({
    db: t.db,
    providers,
    comms: { providers },
    payments: createFakePaymentProvider(),
  });
  await handlers['desk.inbound_recovery_due'](
    {
      id: randomUUID(),
      businessId: business.businessId,
      type: 'desk.inbound_recovery_due' as const,
      attempt: 1,
      payload: due.payload,
    },
    at,
  );
  return due;
}
const resolvePath = (id: string) =>
  API_ROUTES.resolveException.path.replace(':exceptionId', encodeURIComponent(id));

it.each([
  { id: 'W4', body: 'Are you insured?', failed: false },
  { id: 'W5', body: 'Can you repair my tap?', failed: true },
])(
  '$id preserves final silence, request, evidence and desk ownership, and records an actual disposition',
  async ({ body, failed }) => {
    at = T0;
    const received = await inbound(body);
    const sentBefore = providers.messaging.sent.length;
    const client = failed
      ? new FakeModelClient({
          router: ({ system }) =>
            system === COMMUNICATION_SYSTEM
              ? routerReading({ communication: { kind: 'none', confidence: 1 } })
              : { error: 'synthetic provider unavailable' },
          specialist: () => ({ error: 'synthetic provider unavailable' }),
          composer: () => ({ error: 'synthetic provider unavailable' }),
        })
      : new FakeModelClient({
          router: () =>
            routerReading({
              intent: 'general_question',
              asks: [{ intent: 'general_question', words: body }],
              turnKind: 'question',
            }),
          composer: () => composerWrites(''),
        });
    await workDeskQueue(t.db, business, { providers, now: () => at, quietMs: 0, desk: { client } });
    const held = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, received.partyId));
    expect(held?.file.held.length).toBeGreaterThan(0);
    const before = await cards(received.conversationId);
    expect(before.length).toBeGreaterThan(0);
    for (const card of before) {
      expect(card).toMatchObject({
        kind: 'held',
        assignee: 'desk',
        job: { jobId: held!.jobId },
        recovery: {
          failureKind: failed ? 'model_failure' : 'unresolved_hold',
          customerPartyId: received.partyId,
          originalMessage: body,
          notification: 'not_recorded',
          acknowledgement: 'not_recorded',
          nextAction: 'inspect_and_answer',
        },
      });
      if (card.kind === 'held' && failed)
        expect(card.recovery?.evidence.join(' ')).toContain('synthetic provider unavailable');
    }
    // Public delivery words and stored turns both prove that a card is not an answer.
    expect(providers.messaging.sent.slice(sentBefore).map((sent) => sent.body)).toEqual([]);
    expect(
      await t.admin(
        "select body from turns where business_id=$1 and conversation_id=$2 and direction='outbound'",
        [business.businessId, received.conversationId],
      ),
    ).toEqual([]);
    expect(await cards(received.conversationId, other)).toEqual([]);
    await workDeskQueue(t.db, business, { providers, now: () => at, quietMs: 0, desk: { client } });
    await withBusiness(t.db, business, async (scope) => {
      const latest = (await loadCaseFile(scope, held!.file.id))!;
      await saveCaseFile(scope, latest, { by: BY, now: at });
    });
    expect((await cards(received.conversationId)).map((card) => card.id)).toEqual(
      before.map((card) => card.id),
    );
    // Reassigning is ownership, never acknowledgement.
    const reassign = API_ROUTES.reassignException.path.replace(
      ':exceptionId',
      encodeURIComponent(before[0]!.id),
    );
    expect((await request(reassign, { to: 'founder' })).status).toBe(200);
    expect((await cards(received.conversationId))[0]).toMatchObject({
      assignee: 'founder',
      recovery: { acknowledgement: 'not_recorded' },
    });
    expect(
      (await request(resolvePath(before[0]!.id), { resolution: 'cleared', note: 'Simulated review' })).status,
    ).toBe(403);
    await withBusiness(t.db, business, (scope) =>
      reassignException(scope, {
        key: before[0]!.id,
        to: 'desk',
        by: partyActor(business.parties.owner),
        at,
      }),
    );
    expect((await request(resolvePath(before[0]!.id), { resolution: 'cleared' })).status).toBe(400);
    expect(
      (await request(resolvePath(before[0]!.id), { resolution: 'sent', note: 'simulated disposition' }))
        .status,
    ).toBe(400);
    const human = partyActor(business.parties.operator);
    await withBusiness(t.db, business, (scope) =>
      setConversationControl(scope, {
        conversationId: received.conversationId,
        control: 'human',
        by: human,
        at,
      }),
    );
    const humanWords = failed
      ? 'Simulated operator response: please send the postcode so I can arrange the tap repair.'
      : 'Simulated operator response: our sample insurance policy covers this work.';
    expect(
      await sendMessage(
        t.db,
        business,
        {
          preparedThrough: await withBusiness(t.db, business, (scope) =>
            customerInputSequence(scope, received.partyId),
          ),
          sender: 'desk.human_reply',
          approver: human,
          toPartyId: received.partyId,
          body: humanWords,
          idempotencyKey: `human-recovery:${received.turnId}`,
        },
        { providers, now: () => at },
      ),
    ).toMatchObject({ outcome: 'sent' });
    expect(providers.messaging.sent.slice(sentBefore).map((sent) => sent.body)).toEqual([humanWords]);
    for (const card of before)
      expect(
        (
          await request(resolvePath(card.id), {
            resolution: 'cleared',
            note: 'Simulated operator review: answered through the recorded fake provider; human control retained.',
          })
        ).status,
      ).toBe(200);
    expect(await cards(received.conversationId)).toEqual([]);
    const settled = (await withBusiness(t.db, business, (scope) => loadCaseFile(scope, held!.file.id)))!;
    expect(settled.file.held).toEqual([]);
    expect(
      settled.file.releases.every((release) => release.words.startsWith('Simulated operator review:')),
    ).toBe(true);
    await withBusiness(t.db, business, (scope) => saveCaseFile(scope, settled, { by: BY, now: at }));
    expect(await cards(received.conversationId)).toEqual([]);
    expect(
      await withBusiness(t.db, business, (scope) => conversationControl(scope, received.conversationId)),
    ).toMatchObject({ control: 'human' });
    const rows = await t.admin(
      // Ben's call task for the new lead (WP2) is its own card, not one of these.
      "select resolved_by, resolution, resolution_note from exceptions where business_id=$1 and conversation_id=$2 and reason <> 'call_task'",
      [business.businessId, received.conversationId],
    );
    expect(rows).toHaveLength(before.length);
    expect(
      rows.every(
        (row) =>
          row.resolved_by === human &&
          row.resolution === 'cleared' &&
          typeof row.resolution_note === 'string',
      ),
    ).toBe(true);
    expect(providers.messaging.sent.slice(sentBefore).map((sent) => sent.body)).toEqual([humanWords]);
    expect(
      await t.admin(
        "select body, approver, status from turns where business_id=$1 and conversation_id=$2 and direction='outbound'",
        [business.businessId, received.conversationId],
      ),
    ).toMatchObject([{ body: humanWords, approver: human, status: 'sent' }]);
  },
);

it('D1 exhausted inbound retries produce one visible recovery with the original request and attempt evidence', async () => {
  at = T0;
  const received = await inbound('Can you repair my tap?');
  const desk = {
    handleTurn: async () => {
      throw new Error('synthetic persistent fault');
    },
    clockPass: async () => {
      throw new Error('unexpected clock call');
    },
  };
  for (let n = 1; n <= MAX_ATTEMPTS; n++) {
    await runDeskQueue(t.db, business, { desk, now: () => at, quietMs: 0 });
    at = new Date(at.getTime() + RETRY_BASE_MS * 2 ** (n - 1));
  }
  // Out of attempts: the holding line is queued and Ben has nothing yet. His card comes two hours on.
  expect(await cards(received.conversationId)).toEqual([]);
  expect(
    await t.admin('select id from queue.jobs where business_id=$1 and dedupe_key=$2', [
      business.businessId,
      `desk.holding_line:${received.turnId}`,
    ]),
  ).toHaveLength(1);
  const due = await recoveryComesDue(received.turnId);
  expect(due.payload).toEqual({ turnId: received.turnId, attempts: MAX_ATTEMPTS, failureCode: 'Error' });
  const visible = await cards(received.conversationId);
  expect(visible).toHaveLength(1);
  expect(visible[0]).toMatchObject({
    kind: 'held',
    assignee: 'desk',
    recovery: {
      failureKind: 'inbound_exhausted',
      originalMessage: 'Can you repair my tap?',
      attempts: MAX_ATTEMPTS,
      reason: expect.stringContaining('synthetic persistent fault'),
      evidence: ['Error'],
      nextAction: 'retry_or_take_over',
      acknowledgement: 'not_recorded',
    },
  });
  await withBusiness(t.db, business, (scope) =>
    raiseInboundRecovery(scope, {
      turnId: received.turnId,
      attempts: MAX_ATTEMPTS,
      failureCode: 'Error',
      by: BY,
      at,
    }),
  );
  expect((await cards(received.conversationId)).map((card) => card.id)).toEqual(
    visible.map((card) => card.id),
  );
  expect(
    (
      await request(resolvePath(visible[0]!.id), {
        resolution: 'cleared',
        note: 'Simulated human disposition: reviewed failed intake, retained manual ownership.',
      })
    ).status,
  ).toBe(200);
  await withBusiness(t.db, business, (scope) =>
    raiseInboundRecovery(scope, {
      turnId: received.turnId,
      attempts: MAX_ATTEMPTS,
      failureCode: 'Error',
      by: BY,
      at,
    }),
  );
  expect(await cards(received.conversationId)).toEqual([]);
  expect(
    await t.admin(
      "select body from turns where business_id=$1 and conversation_id=$2 and direction='outbound'",
      [business.businessId, received.conversationId],
    ),
  ).toEqual([]);
  expect(
    await withBusiness(t.db, business, (scope) =>
      eraseCommunicationRecoveryDiagnostic(scope, {
        turnId: received.turnId,
        by: BY,
        at,
      }),
    ),
  ).toBe(true);
  const records = await t.admin('select record from case_files where business_id=$1 and conversation_id=$2', [
    business.businessId,
    received.conversationId,
  ]);
  expect(records).toHaveLength(1);
  expect(JSON.stringify(records)).not.toContain('synthetic persistent fault');
  expect(
    await t.admin('select recovery_diagnostic from turns where business_id=$1 and id=$2', [
      business.businessId,
      received.turnId,
    ]),
  ).toEqual([{ recovery_diagnostic: null }]);
  await withBusiness(t.db, business, (scope) =>
    raiseInboundRecovery(scope, {
      turnId: received.turnId,
      attempts: MAX_ATTEMPTS,
      failureCode: 'Error',
      failureEvidence: 'synthetic persistent fault',
      by: BY,
      at,
    }),
  );
  expect(
    await t.admin('select recovery_diagnostic from turns where business_id=$1 and id=$2', [
      business.businessId,
      received.turnId,
    ]),
  ).toEqual([{ recovery_diagnostic: null }]);
});

it('preserves a pre-case ordinary Error diagnostic, isolates tenants and erases it without retry restoration', async () => {
  at = T0;
  const received = await inbound('Can you repair my tap?');
  const error = new Error('database connection refused');
  const input = {
    turnId: received.turnId,
    attempts: MAX_ATTEMPTS,
    failureCode: error.name,
    failureEvidence: error.message,
    by: BY,
    at,
  };
  const first = await withBusiness(t.db, business, (scope) => raiseInboundRecovery(scope, input));
  expect(first?.context.recovery?.caseFileId).toBeUndefined();
  expect(first?.jobId).toBeNull();
  const [card] = await cards(received.conversationId);
  expect(card).toMatchObject({
    recovery: {
      reason: 'database connection refused',
      originalMessage: 'Can you repair my tap?',
      customerPartyId: received.partyId,
      attempts: MAX_ATTEMPTS,
    },
  });
  expect(await withBusiness(t.db, other, (scope) => raiseInboundRecovery(scope, input))).toBeNull();
  expect(await cards(received.conversationId, other)).toEqual([]);
  expect(
    await withBusiness(t.db, other, (scope) =>
      eraseCommunicationRecoveryDiagnostic(scope, {
        turnId: received.turnId,
        by: BY,
        at,
      }),
    ),
  ).toBe(false);
  const repeated = await withBusiness(t.db, business, (scope) =>
    raiseInboundRecovery(scope, {
      ...input,
      failureEvidence: 'a different diagnostic',
      attempts: MAX_ATTEMPTS + 1,
    }),
  );
  expect(repeated?.id).toBe(first?.id);
  expect((await cards(received.conversationId))[0]?.recovery?.reason).toBe(error.message);
  await withBusiness(t.db, other, (scope) =>
    raiseInboundRecovery(scope, {
      ...input,
      turnId: other.inboundTurnId,
      failureEvidence: 'other business connection refused',
    }),
  );
  expect(
    await withBusiness(t.db, business, (scope) =>
      eraseCommunicationRecoveryDiagnostic(scope, {
        turnId: received.turnId,
        by: BY,
        at,
      }),
    ),
  ).toBe(true);
  expect(
    await withBusiness(t.db, business, (scope) =>
      eraseCommunicationRecoveryDiagnostic(scope, {
        turnId: received.turnId,
        by: BY,
        at,
      }),
    ),
  ).toBe(false);
  expect(
    await t.admin('select recovery_diagnostic from turns where business_id=$1 and id=$2', [
      business.businessId,
      received.turnId,
    ]),
  ).toEqual([{ recovery_diagnostic: null }]);
  expect(
    await t.admin('select recovery_diagnostic from turns where business_id=$1 and id=$2', [
      other.businessId,
      other.inboundTurnId,
    ]),
  ).toEqual([{ recovery_diagnostic: 'other business connection refused' }]);
  expect((await cards(received.conversationId))[0]?.recovery?.reason).toBeNull();
  await withBusiness(t.db, business, (scope) => raiseInboundRecovery(scope, input));
  expect((await cards(received.conversationId))[0]?.recovery?.reason).toBeNull();
  const events = await t.admin(
    'select type, payload from events where business_id=$1 and subject_id=$2 order by seq',
    [business.businessId, received.turnId],
  );
  expect(
    events.filter((event) => event.type === 'turn.recovery_diagnostic_changed').map((event) => event.payload),
  ).toEqual([{ retained: true }, { retained: false }]);
  expect(JSON.stringify(events)).not.toContain(error.message);
  expect(
    (
      await request(resolvePath(card!.id), {
        resolution: 'cleared',
        note: 'Simulated disposition after diagnostic erasure.',
      })
    ).status,
  ).toBe(200);
  expect(await withBusiness(t.db, business, (scope) => raiseInboundRecovery(scope, input))).toMatchObject({
    id: first!.id,
    recoveryState: 'resolved',
  });
  expect(await cards(received.conversationId)).toEqual([]);
  expect(
    await t.admin('select recovery_diagnostic from turns where business_id=$1 and id=$2', [
      business.businessId,
      received.turnId,
    ]),
  ).toEqual([{ recovery_diagnostic: null }]);
});

it.each([false, true])(
  'bounds and sanitizes retained evidence with case present=%s, then erases the sole copy',
  async (withCase) => {
    at = T0;
    const received = await inbound('Are you insured?');
    if (withCase)
      await workDeskQueue(t.db, business, {
        providers,
        now: () => at,
        quietMs: 0,
        desk: {
          client: new FakeModelClient({
            router: () =>
              routerReading({
                intent: 'general_question',
                asks: [{ intent: 'general_question', words: 'Are you insured?' }],
                turnKind: 'question',
              }),
            composer: () => composerWrites(''),
          }),
        },
      });
    const dirty =
      'database connection refused {"Authorization":"Bearer synthetic-sensitive-value","body":"invented payload"}';
    await withBusiness(t.db, business, (scope) =>
      raiseInboundRecovery(scope, {
        turnId: received.turnId,
        attempts: MAX_ATTEMPTS,
        failureCode: 'Error',
        failureEvidence: dirty,
        by: BY,
        at,
      }),
    );
    const visible = (await cards(received.conversationId)).find(
      (card) => card.recovery?.failureKind === 'inbound_exhausted',
    )!;
    expect(visible.recovery?.reason).toBe('[redacted diagnostic]');
    const stored = await t.admin(
      'select record from case_files where business_id=$1 and conversation_id=$2',
      [business.businessId, received.conversationId],
    );
    expect(JSON.stringify(stored)).not.toContain(dirty);
    expect(JSON.stringify(stored)).not.toContain('synthetic-sensitive-value');
    expect(JSON.stringify(stored)).not.toContain('[redacted diagnostic]');
    await withBusiness(t.db, business, (scope) =>
      eraseCommunicationRecoveryDiagnostic(scope, {
        turnId: received.turnId,
        by: BY,
        at,
      }),
    );
    const after = (await cards(received.conversationId)).find((card) => card.id === visible.id)!;
    expect(after.recovery?.reason).toBeNull();
    expect(after.recovery?.originalMessage).toBe('Are you insured?');
    expect(after.recovery?.acknowledgement).toBe('not_recorded');
  },
);

it.each([
  'database connection refused ' + 'retry unavailable '.repeat(1000),
  'database connection refused password synthetic-value',
  'database connection refused access_token synthetic-value',
  'Can you repair my tap?',
  'database connection refused api_key synthetic-value',
  'database connection refused Ｂｅａｒｅｒ synthetic-value',
  'database connection refused token\u200b synthetic-value',
  'database connection refused https://provider.invalid?token=synthetic-value',
  'database connection refused sk-syntheticlongcredentialvalue',
  'database connection refused person@example.invalid',
  'database connection refused\nraw provider output',
])('retains only bounded sanitized diagnostics for hostile input %#', async (diagnostic) => {
  const received = await inbound('Can you repair my tap?');
  await withBusiness(t.db, business, (scope) =>
    raiseInboundRecovery(scope, {
      turnId: received.turnId,
      attempts: MAX_ATTEMPTS,
      failureCode: 'Error',
      failureEvidence: diagnostic,
      by: BY,
      at,
    }),
  );
  const reason = (await cards(received.conversationId))[0]!.recovery!.reason!;
  expect(reason.length).toBeLessThanOrEqual(500);
  expect(reason).not.toContain('synthetic-value');
  expect(reason).not.toContain('syntheticlongcredentialvalue');
  expect(reason).not.toContain('person@example.invalid');
  expect(reason).not.toContain('raw provider output');
  if (diagnostic.startsWith('database connection refused retry unavailable'))
    expect(reason).toMatch(/^database connection refused retry unavailable/);
  else expect(reason).toBe('[redacted diagnostic]');
  const [turn] = await t.admin('select recovery_diagnostic from turns where business_id=$1 and id=$2', [
    business.businessId,
    received.turnId,
  ]);
  expect(turn?.recovery_diagnostic).toBe(reason);
  const events = await t.admin('select payload from events where business_id=$1 and subject_id=$2', [
    business.businessId,
    received.turnId,
  ]);
  expect(events.some((event) => JSON.stringify(event.payload).includes(reason))).toBe(false);
});

it('keeps exhausted new enquiries separate from a closed prior case and a distinct job', async () => {
  at = T0;
  const received = await inbound('Are you insured?');
  await workDeskQueue(t.db, business, {
    providers,
    now: () => at,
    quietMs: 0,
    desk: {
      client: new FakeModelClient({
        router: () =>
          routerReading({
            intent: 'general_question',
            asks: [{ intent: 'general_question', words: 'Are you insured?' }],
            turnKind: 'question',
          }),
        composer: () => composerWrites(''),
      }),
    },
  });
  const prior = await withBusiness(t.db, business, async (scope) => {
    const stored = (await openCaseFileOf(scope, received.partyId))!;
    stored.file.stage = 'done';
    return saveCaseFile(scope, stored, { by: BY, now: at });
  });
  expect(prior.jobId).not.toBe(business.jobId);
  for (const jobId of [null, business.jobId]) {
    const turnId = randomUUID();
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx.insert(schema.turns).values({
        id: turnId,
        businessId: business.businessId,
        conversationId: received.conversationId,
        direction: 'inbound',
        channel: 'whatsapp',
        status: 'received',
        body: 'A new request after the prior job closed',
        retentionClass: 'conversation',
        jobId,
      });
      await appendEvent(scope, {
        type: 'turn.recorded',
        actor: BY,
        subjectId: turnId,
        payload: {
          conversationId: received.conversationId,
          direction: 'inbound',
          channel: 'whatsapp',
          ...(jobId ? { jobId } : {}),
        },
        idempotencyKey: `recovery-test:new:${turnId}`,
      });
      const recovery = await raiseInboundRecovery(scope, {
        turnId,
        attempts: MAX_ATTEMPTS,
        failureCode: 'Error',
        by: BY,
        at,
      });
      expect(recovery?.jobId).toBe(jobId);
      expect(recovery?.context.recovery?.caseFileId).toBeUndefined();
    });
    const card = (await cards(received.conversationId)).find((item) => item.recovery?.turnId === turnId)!;
    expect(card).toBeDefined();
    expect(card.job?.jobId ?? null).toBe(jobId);
    expect(card.recovery?.request).toBe('A new request after the prior job closed');
  }
  const unchanged = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, prior.file.id));
  expect(unchanged).toEqual(prior);
});

it('preserves intentional STOP silence and human-controlled conversations without inventing failure work', async () => {
  at = T0;
  const client = new FakeModelClient({
    router: () => routerReading({ communication: { kind: 'none', confidence: 1 } }),
  });
  const stop = await inbound('STOP');
  await workDeskQueue(t.db, business, { providers, now: () => at, quietMs: 0, desk: { client } });
  // The owner's approved plan (HAO-385): a stop is honoured at once, with nothing waiting for Ben.
  expect(await cards(stop.conversationId)).toEqual([]);
  expect(await t.admin('select scope from consents where recorded_from_turn_id=$1', [stop.turnId])).toEqual([
    { scope: 'all' },
  ]);
  expect(client.calls).toEqual([]);
  const received = await inbound('Are you insured?');
  await withBusiness(t.db, business, (scope) =>
    setConversationControl(scope, {
      conversationId: received.conversationId,
      control: 'human',
      by: partyActor(business.parties.operator),
      at,
    }),
  );
  await workDeskQueue(t.db, business, { providers, now: () => at, quietMs: 0, desk: { client } });
  expect(client.calls.map((call) => call.role)).toEqual(['router']);
  expect(await cards(received.conversationId)).toEqual([]);
});

it('shared delivery producer preserves unknown evidence and never sends, acknowledges or reopens disposed work', async () => {
  at = T0;
  const received = await inbound('Can you repair my tap?');
  const outbound = await sendMessage(
    t.db,
    business,
    {
      preparedThrough: await withBusiness(t.db, business, (scope) =>
        customerInputSequence(scope, received.partyId),
      ),
      sender: 'desk.human_reply',
      approver: partyActor(business.parties.operator),
      toPartyId: received.partyId,
      body: 'Simulated operator question: what is the postcode?',
      idempotencyKey: `recovery-test:${received.turnId}`,
    },
    { providers, now: () => at },
  );
  expect(outbound.outcome).toBe('sent');
  const [turn] = await t.admin<{ id: string }>(
    "select id from turns where business_id=$1 and conversation_id=$2 and direction='outbound'",
    [business.businessId, received.conversationId],
  );
  const input = {
    conversationId: received.conversationId,
    jobId: null,
    sourceId: `delivery:${turn!.id}`,
    failureKind: 'delivery_unknown' as const,
    turnId: turn!.id,
    by: BY,
    at,
  };
  const count = providers.messaging.sent.length;
  for (let n = 0; n < 3; n++)
    await withBusiness(t.db, business, (scope) => raiseCommunicationRecovery(scope, input));
  const visible = await cards(received.conversationId);
  expect(visible).toHaveLength(1);
  expect(visible[0]).toMatchObject({
    recovery: {
      failureKind: 'delivery_unknown',
      originalMessage: 'Can you repair my tap?',
      outgoingMessage: 'Simulated operator question: what is the postcode?',
      outgoingStatus: 'sent',
      nextAction: 'reconcile_delivery',
      notification: 'not_recorded',
      acknowledgement: 'not_recorded',
    },
  });
  expect(providers.messaging.sent).toHaveLength(count);
  // A later STOP at the same synthetic time cannot replace the original request on the card.
  expect(
    await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: received.phone,
        to: business.businessPhone,
        body: 'STOP',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now: () => at },
    ),
  ).toMatchObject({ outcome: 'recorded' });
  expect((await cards(received.conversationId))[0]).toMatchObject({
    id: visible[0]!.id,
    recovery: {
      originalMessage: 'Can you repair my tap?',
      contactStopped: true,
      failureKind: 'delivery_unknown',
      acknowledgement: 'not_recorded',
    },
  });
  // The receipt that says it arrived settles the question, so the card closes itself: Ben is not
  // asked to reconcile a delivery the provider has since confirmed.
  if (outbound.outcome !== 'sent' || !outbound.deliveryId) throw new Error('expected accepted send');
  expect(
    await deliveryReported(
      t.db,
      business,
      {
        deliveryId: outbound.deliveryId,
        status: 'delivered',
      },
      { providers, now: () => at },
    ),
  ).toMatchObject({ outcome: 'delivered' });
  expect(
    await withBusiness(t.db, business, (scope) => raiseCommunicationRecovery(scope, input)),
  ).toMatchObject({ recoveryState: 'resolved' });
  expect(await cards(received.conversationId)).toEqual([]);
  expect(providers.messaging.sent).toHaveLength(count);
  // Drain this test's turns. Each is read for opt-outs first (decision 061), so only that reading answers.
  await workDeskQueue(t.db, business, {
    providers,
    now: () => at,
    quietMs: 0,
    desk: {
      client: new FakeModelClient({
        router: ({ system }) =>
          system === COMMUNICATION_SYSTEM
            ? { communication: { kind: 'none', confidence: 1 } }
            : { error: 'synthetic provider unavailable' },
      }),
    },
  });
});

it('a later real held-item release closes its projected recovery on the same durable save', async () => {
  at = T0;
  const received = await inbound('Are you insured?');
  const client = new FakeModelClient({
    router: () =>
      routerReading({
        intent: 'general_question',
        asks: [{ intent: 'general_question', words: 'Are you insured?' }],
        turnKind: 'question',
      }),
    composer: () => composerWrites(''),
  });
  await workDeskQueue(t.db, business, { providers, now: () => at, quietMs: 0, desk: { client } });
  expect((await cards(received.conversationId)).length).toBeGreaterThan(0);
  await withBusiness(t.db, business, async (scope) => {
    const stored = (await openCaseFileOf(scope, received.partyId))!;
    for (const item of [...stored.file.held]) {
      const released = releaseItem(
        stored.file,
        item.id,
        item.approver,
        'Simulated operator disposition: this enquiry was withdrawn.',
        { now: () => at },
      );
      expect(released.ok).toBe(true);
    }
    await saveCaseFile(scope, stored, { by: partyActor(business.parties.operator), now: at });
  });
  expect(await cards(received.conversationId)).toEqual([]);
  expect(
    await t.admin(
      "select resolution from exceptions where business_id=$1 and conversation_id=$2 and reason <> 'call_task'",
      [business.businessId, received.conversationId],
    ),
  ).toMatchObject([{ resolution: 'cleared' }]);
});

it('does not commit exhausted inbound failure when durable recovery creation fails', async () => {
  at = T0;
  const received = await inbound('Can you repair my tap?');
  const desk = {
    handleTurn: async () => {
      throw new Error('synthetic persistent fault');
    },
    clockPass: async () => {
      throw new Error('unexpected clock call');
    },
  };
  for (let n = 1; n < MAX_ATTEMPTS; n++) {
    await runDeskQueue(t.db, business, { desk, now: () => at, quietMs: 0 });
    at = new Date(at.getTime() + RETRY_BASE_MS * 2 ** (n - 1));
  }
  // The recovery is now the queued job that raises Ben's card two hours on. Fail its actual INSERT;
  // this synthetic trigger is confined to this in-memory DB.
  await t.admin(
    `create function refuse_recovery_test() returns trigger language plpgsql as $$ begin if new.type = 'desk.inbound_recovery_due' then raise exception 'synthetic recovery unavailable'; end if; return new; end $$`,
  );
  await t.admin(
    'create trigger refuse_recovery_test before insert on queue.jobs for each row execute function refuse_recovery_test()',
  );
  try {
    const onError = vi.fn();
    const pass = await runDeskQueue(t.db, business, { desk, now: () => at, quietMs: 0, onError });
    expect(pass.turns).toEqual([]);
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(Error), {
      turnId: received.turnId,
      attempts: MAX_ATTEMPTS - 1,
      gaveUp: false,
    });
    expect(await failure(Promise.reject(onError.mock.calls[0]![0]))).toContain(
      'synthetic recovery unavailable',
    );
    const rows = await t.admin(
      'select o.status, o.attempts from event_outbox o join events e on e.id=o.event_id and e.business_id=o.business_id where o.business_id=$1 and e.subject_id=$2',
      [business.businessId, received.turnId],
    );
    expect(rows).toMatchObject([{ status: 'pending', attempts: MAX_ATTEMPTS - 1 }]);
    expect(await cards(received.conversationId)).toEqual([]);
  } finally {
    await t.admin('drop trigger refuse_recovery_test on queue.jobs');
    await t.admin('drop function refuse_recovery_test()');
  }
  at = new Date(at.getTime() + DESK_PASS_LEASE_MS + 1);
  await runDeskQueue(t.db, business, { desk, now: () => at, quietMs: 0 });
  expect(await cards(received.conversationId)).toEqual([]);
  await recoveryComesDue(received.turnId);
  expect(await cards(received.conversationId)).toHaveLength(1);
});

it('does not turn a desk disposition into a named approver or landlord-rule decision', async () => {
  at = T0;
  const received = await inbound('Are you insured?');
  const client = new FakeModelClient({
    router: () =>
      routerReading({
        intent: 'general_question',
        asks: [{ intent: 'general_question', words: 'Are you insured?' }],
        turnKind: 'question',
      }),
    composer: () => composerWrites(''),
  });
  await workDeskQueue(t.db, business, { providers, now: () => at, quietMs: 0, desk: { client } });
  const named = {
    kind: 'rules' as const,
    id: business.parties.landlordAgent,
    then: { kind: 'human' as const, id: business.parties.landlordAgent },
  };
  await withBusiness(t.db, business, async (scope) => {
    const stored = (await openCaseFileOf(scope, received.partyId))!;
    stored.file.held.forEach((item) => {
      item.approver = named;
    });
    await saveCaseFile(scope, stored, { by: BY, now: at });
  });
  const before = await cards(received.conversationId);
  for (const card of before)
    expect(
      (
        await request(resolvePath(card.id), {
          resolution: 'cleared',
          note: 'Simulated operator disposition that cannot satisfy a landlord rule.',
        })
      ).status,
    ).toBe(400);
  expect(await cards(received.conversationId)).toHaveLength(before.length);
  const stored = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, received.partyId)))!;
  expect(stored.file.held.every((item) => item.approver.kind === 'rules')).toBe(true);
  expect(stored.file.releases).toEqual([]);
});

it.each([
  ...(['whatsapp', 'sms'] as const).flatMap(
    (channel) =>
      [
        ['confirm_opt_out', false, channel],
        ['decline_opt_out', false, channel],
        ['confirm_opt_out', true, channel],
        ['decline_opt_out', true, channel],
      ] as const,
  ),
] as const)(
  'source opt-out review %s survives later input (ownership transfer %s, channel %s)',
  async (decision, transfer, channel) => {
    at = new Date(T0.getTime() + 2_000_000);
    // The owner's approved plan (HAO-385) asks about an unsure stop with no card; one that also asks us
    // to delete their data is a legal request, so it is still Ben's to confirm or decline.
    const source = await inbound(ERASE_AND_STOP, channel);
    const client = new FakeModelClient({
      router: ({ system, user }) =>
        routerReading({
          communication: {
            kind: classifiedSource({ system, user })?.endsWith(ERASE_AND_STOP) ? 'all_contact' : 'none',
            confidence: classifiedSource({ system, user })?.endsWith(ERASE_AND_STOP) ? 0.5 : 1,
          },
          intent: 'general_question',
          asks: [{ intent: 'general_question', words: 'Any update?' }],
          turnKind: 'question',
        }),
      composer: () => composerWrites(''),
    });
    const run = () =>
      workDeskQueue(t.db, business, { providers, now: () => at, quietMs: 0, desk: { client } });
    await run();
    const card = (await cards(source.conversationId)).find(
      (row) => row.recovery?.communicationReview?.requiresConfirmation,
    );
    expect(card?.recovery?.communicationReview?.proposedKind).toBe('all_contact');
    at = new Date(at.getTime() + 10_000);
    const later = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: source.phone,
        to: business.businessPhone,
        body: 'Any update?',
        providerMessageId: randomUUID(),
      },
      { now: () => at },
    );
    if (later.outcome !== 'recorded') throw new Error(later.outcome);
    const before = providers.messaging.sent.length;
    const continued = await run();
    expect(continued.turns.find((row) => row.turnId === later.turnId)?.outcome.outcome).toBe('handled');
    expect(
      await t.admin(
        "select status from event_outbox where event_id in (select id from events where subject_id=$1 and type='turn.recorded')",
        [later.turnId],
      ),
    ).toEqual([{ status: 'delivered' }]);
    expect(providers.messaging.sent.length).toBe(before);
    let ownerRevision: string | undefined;
    if (transfer)
      await withBusiness(t.db, business, async (scope) => {
        await setConversationControl(scope, {
          conversationId: source.conversationId,
          control: 'desk',
          by: partyActor(business.parties.owner),
          at,
        });
        await setConversationControl(scope, {
          conversationId: source.conversationId,
          control: 'human',
          by: partyActor(business.parties.owner),
          at,
        });
        ownerRevision = (await conversationControl(scope, source.conversationId)).revision;
      });
    const apply = () =>
      request(resolvePath(card!.id), { resolution: decision, note: 'Synthetic source-message review' });
    expect((await apply()).status).toBe(200);
    expect((await apply()).status).toBe(200);
    const control = await withBusiness(t.db, business, (scope) =>
      conversationControl(scope, source.conversationId),
    );
    if (transfer) expect(control.revision).toBe(ownerRevision);
    else expect(control.control).toBe(decision === 'decline_opt_out' ? 'desk' : 'human');
    // The later input was already handled while Ben's review stayed open; resolving it must not replay it.
    const result = await run();
    expect(result.turns.some((row) => row.turnId === later.turnId)).toBe(false);
    expect(
      await t.admin(
        "select status from event_outbox where event_id in (select id from events where subject_id=$1 and type='turn.recorded')",
        [later.turnId],
      ),
    ).toEqual([{ status: 'delivered' }]);
    const file = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, source.partyId));
    expect(file?.file.turns.some((turn) => turn.id === later.turnId && turn.body === 'Any update?')).toBe(
      true,
    );
    expect(
      await t.admin('select scope,recorded_from_turn_id from consents where recorded_from_turn_id=$1', [
        source.turnId,
      ]),
    ).toEqual(decision === 'confirm_opt_out' ? [{ scope: 'all', recorded_from_turn_id: source.turnId }] : []);
    expect(
      await t.admin(
        "select payload from events where subject_id=(select id from exceptions where public_key=$1) and type='exception.resolved'",
        [card!.id],
      ),
    ).toEqual([{ payload: { resolution: 'cleared', communicationDecision: decision } }]);
    const raw = await t.admin<{ payload: { arguments: { kind: string; confidence: number } } }>(
      "select payload from events where subject_id=$1 and type='router.decided' and payload->>'action'='communication.classified'",
      [source.turnId],
    );
    expect(raw[0]?.payload.arguments).toMatchObject({ kind: 'all_contact', confidence: 0.5 });
    if (decision === 'confirm_opt_out' || transfer) expect(providers.messaging.sent.length).toBe(before);
  },
);

it.each(['whatsapp', 'sms'] as const)(
  'asks about an unsure stop on %s, with no card and no consent changed',
  async (channel) => {
    at = new Date(T0.getTime() + 2_500_000);
    const source = await inbound('Please stop all contact.', channel);
    const client = new FakeModelClient({
      router: () => routerReading({ communication: { kind: 'all_contact', confidence: 0.5 } }),
      composer: () => composerWrites(''),
    });
    await workDeskQueue(t.db, business, { providers, now: () => at, quietMs: 0, desk: { client } });
    // The owner's approved plan (HAO-385): an unsure stop is asked about once (ruling 277), on both channels.
    expect((await cards(source.conversationId)).filter((card) => card.recovery?.communicationReview)).toEqual(
      [],
    );
    expect(
      providers.messaging.sent
        .filter((message) => message.to === source.phone)
        .map((message) => message.body)
        .join(' '),
    ).toContain('Just to check, did you mean to stop all messages from us?');
    expect(await t.admin('select id from consents where recorded_from_turn_id=$1', [source.turnId])).toEqual(
      [],
    );
  },
);

it.each(['whatsapp', 'sms'] as const)(
  'unsure source opt-out reviews never hand the conversation over on %s, and declining them leaves it with the desk',
  async (channel) => {
    at = new Date(T0.getTime() + 3_000_000);
    const source = await inbound('Please check whether I asked to stop and delete my data.', channel);
    const client = new FakeModelClient({
      router: () => routerReading({ communication: { kind: 'all_contact', confidence: 0.5 } }),
    });
    const run = () =>
      workDeskQueue(t.db, business, { providers, now: () => at, quietMs: 0, desk: { client } });
    await run();
    at = new Date(at.getTime() + 10_000);
    await receiveMessage(
      t.db,
      business,
      {
        channel,
        from: source.phone,
        to: business.businessPhone,
        body: 'Another uncertain request to delete my data.',
        providerMessageId: randomUUID(),
      },
      { now: () => at },
    );
    await run();
    const reviews = (await cards(source.conversationId)).filter(
      (card) => card.recovery?.communicationReview?.requiresConfirmation,
    );
    expect(reviews).toHaveLength(2);
    expect(
      (await withBusiness(t.db, business, (scope) => conversationControl(scope, source.conversationId)))
        .control,
    ).toBe('desk');
    for (const [index, card] of reviews.entries()) {
      expect(
        (
          await request(resolvePath(card.id), {
            resolution: 'decline_opt_out',
            note: 'Synthetic source reviewed separately',
          })
        ).status,
      ).toBe(200);
      const control = await withBusiness(t.db, business, (scope) =>
        conversationControl(scope, source.conversationId),
      );
      // The captain, 23 Oct 2026, Q16: an unsure reading only waits for Ben; the desk keeps the conversation.
      expect(control.control, `after review ${index + 1}`).toBe('desk');
    }
    expect(await t.admin('select id from consents where recorded_from_turn_id=$1', [source.turnId])).toEqual(
      [],
    );
  },
);

it.each(['call_only', 'calls_allowed'] as const)(
  'Ben confirms an open %s review with a single sourced confirmation obligation',
  async (kind) => {
    at = new Date(T0.getTime() + 4_000_000);
    const source = await inbound(
      kind === 'call_only' ? 'Would text be better than calls?' : 'Could you call me now?',
    );
    // "Calls are allowed again" is said only to someone whose calls were stopped before.
    if (kind === 'calls_allowed') {
      const [identifier] = await t.admin<{ id: string }>(
        'select id from party_identifiers where business_id=$1 and party_id=$2',
        [business.businessId, source.partyId],
      );
      await withBusiness(t.db, business, (scope) =>
        recordOptOut(scope, {
          identifierId: identifier!.id,
          partyId: source.partyId,
          scope: 'call',
          by: partyActor(source.partyId),
          recordedAt: T0,
        }),
      );
    }
    // The desk raises no card for an unsure call preference now (HAO-385). One the earlier desk raised
    // stays open for Ben (the strict hand-off sweep keeps it), so confirming it still has to work.
    await withBusiness(t.db, business, async (scope) => {
      const control = await conversationControl(scope, source.conversationId);
      await raiseCommunicationRecovery(scope, {
        conversationId: source.conversationId,
        jobId: null,
        sourceId: `confirm_opt_out:${source.turnId}`,
        turnId: source.turnId,
        failureKind: 'unresolved_hold',
        by: BY,
        at,
        communicationReview: {
          requiresConfirmation: true,
          sourceTurnIds: [source.turnId],
          proposedKind: kind,
          confidence: 0.5,
          threshold: 0.9,
          previousControl: control.control,
          previousRevision: control.revision,
          reviewRevision: control.revision,
        },
      });
    });
    const card = (await cards(source.conversationId)).find(
      (row) => row.recovery?.communicationReview?.requiresConfirmation,
    );
    expect(card?.recovery?.communicationReview?.proposedKind).toBe(kind);
    const decide = () =>
      request(resolvePath(card!.id), {
        resolution: 'confirm_opt_out',
        note: 'Synthetic CALL-only review confirmed',
      });
    expect((await decide()).status).toBe(200);
    expect((await decide()).status).toBe(200);
    const jobs = await t.admin<{ id: string; payload: { consentId: string } }>(
      "select id,payload from queue.jobs where business_id=$1 and type='communication.confirm_preference' and payload->>'turnId'=$2",
      [business.businessId, source.turnId],
    );
    expect(jobs).toHaveLength(1);
    expect(
      await t.admin('select scope,recorded_from_turn_id from consents where id=$1', [
        jobs[0]!.payload.consentId,
      ]),
    ).toEqual([{ scope: 'call', recorded_from_turn_id: source.turnId }]);
    const worker = createWorker({
      db: t.db,
      clock: () => at,
      handlers: queueHandlers({
        db: t.db,
        providers,
        comms: { providers },
        payments: createFakePaymentProvider(),
      }),
    });
    const before = providers.messaging.sent.length;
    await worker.runDue();
    await worker.runDue();
    expect(await t.admin('select status from queue.jobs where id=$1', [jobs[0]!.id])).toEqual([
      { status: 'done' },
    ]);
    const result = await t.admin<{
      payload: { arguments: { consentId: string; outcome: string; reason: string } };
    }>(
      "select payload from events where subject_id=$1 and type='router.decided' and payload->>'action'='communication.confirmation'",
      [source.turnId],
    );
    expect(result).toHaveLength(1);
    expect(result[0]!.payload.arguments).toMatchObject({
      consentId: jobs[0]!.payload.consentId,
      outcome: 'sent',
      reason: 'sent',
    });
    // One confirmation; the desk may also answer the rest of the source message (the captain's Q16).
    const line =
      kind === 'call_only'
        ? "No problem, we won't call. We'll text instead. Reply STOP any time to stop all messages."
        : 'No problem, calls are allowed again. Reply STOP any time to stop all messages.';
    expect(providers.messaging.sent.slice(before).filter((send) => send.body === line)).toHaveLength(1);
  },
);
