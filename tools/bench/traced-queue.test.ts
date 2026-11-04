import { randomUUID } from 'node:crypto';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { TraceCollector, span, withTrace } from '@handy-os/telemetry';
import type { QueueHandlers, QueueWork } from '@handy-os/worker';
import {
  captureInspection,
  conversationSpans,
  inspectionMarkdown,
  emptyInspection,
  inspectionTimeline,
  inspectState,
} from '../conversations/inspection';
import { tracedDeskPass, tracedQueue } from './traced-queue';

it.each(['inbound', 'stall watch'])(
  'collects %s routing before a nested desk turn and preserves failures',
  async () => {
    const trace = new TraceCollector(Infinity);
    const draining = () => false;
    const failure = new Error('routing failed');
    const pass = tracedDeskPass(trace, async (isDraining: () => boolean) => {
      expect(isDraining).toBe(draining);
      await span('router', 'intake', () => span('model', 'classification', () => 'new case'));
      await withTrace(trace, () => span('turn', 'desk turn', () => 'done'));
      return span('router', 'refusal', () => {
        throw failure;
      });
    });
    await expect(pass(draining)).rejects.toBe(failure);
    expect(trace.since().map((s) => s.name)).toEqual(['intake', 'classification', 'desk turn', 'refusal']);
    expect(trace.since().at(-1)?.error).toContain('routing failed');
  },
);

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let seeds: Awaited<ReturnType<typeof seedTestBusinesses>>;
beforeAll(async () => {
  database = await createTestDatabase();
  seeds = await seedTestBusinesses(database.db);
});
afterAll(async () => {
  await database?.close();
});

it.each([
  ['quote.flex_refresh', 'versionId', 'quoteVersionId'],
  ['quote.refresh_flex', 'versionId', 'quoteVersionId'],
  ['quote.flex_renew', 'versionId', 'quoteVersionId'],
  ['checkout.expire', 'checkoutId', 'checkoutId'],
  ['checkout.cancel_payment', 'checkoutId', 'checkoutId'],
  ['assignment.review', 'assignmentId', 'assignmentId'],
  ['customer.handyman_assigned', 'assignmentId', 'assignmentId'],
  ['masked.reassigned', 'assignmentId', 'assignmentId'],
  ['offer.notify', 'offerId', 'offerId'],
  ['offer.expire', 'offerId', 'offerId'],
  ['invoice.remind', 'invoiceId', 'invoiceId'],
  ['call.ben_missed', 'bridgeId', 'bridgeCallId'],
  ['call.recording.store', 'documentId', 'documentId'],
  ['greeting.follow_up', 'turnId', 'inboundTurnId'],
  ['communication.stop_resume_check', 'turnId', 'inboundTurnId'],
  ['communication.confirm_preference', 'turnId', 'inboundTurnId'],
  ['masked.relay', 'turnId', 'inboundTurnId'],
] as const)('attributes %s work and its failures to the owning case', async (type, field, seedField) => {
  const trace = new TraceCollector(Infinity);
  const failure = new Error('handler failed');
  const handler = vi.fn(async (): Promise<unknown> => {
    throw failure;
  });
  const handlers = tracedQueue({ [type]: handler } as unknown as QueueHandlers, database.db, trace);
  const now = new Date();
  const work = {
    id: 'queued-work',
    businessId: seeds.first.businessId,
    type,
    payload: { [field]: seeds.first[seedField] },
    attempt: 1,
  } as QueueWork;
  await expect((handlers[type] as (w: QueueWork, n: Date) => Promise<unknown>)(work, now)).rejects.toBe(
    failure,
  );
  expect(handler).toHaveBeenCalledExactlyOnceWith(work, now);
  const state = await inspectState(database.db, seeds.first.businessId, seeds.first.customerPhone);
  const selected = conversationSpans(trace.since(), state, '+447700900701');
  expect(selected).toHaveLength(1);
  expect(selected[0]).toMatchObject({ caseId: seeds.first.caseFileId });
  expect(selected[0]?.error).toContain('handler failed');
  handler.mockImplementationOnce(async () => 'completed');
  await expect((handlers[type] as (w: QueueWork, n: Date) => Promise<unknown>)(work, now)).resolves.toBe(
    'completed',
  );
  expect(trace.since().at(-1)).toMatchObject({ caseId: seeds.first.caseFileId, error: null });
  const other = tracedQueue({ [type]: handler } as unknown as QueueHandlers, database.db, trace);
  await expect(
    (other[type] as (w: QueueWork, n: Date) => Promise<unknown>)(
      { ...work, businessId: seeds.second.businessId },
      now,
    ),
  ).rejects.toBe(failure);
  expect(trace.since().at(-1)?.caseId).toBeUndefined();
});

it('retains the complete persisted case in synthetic timeline detail', async () => {
  const state = await inspectState(database.db, seeds.first.businessId, seeds.first.customerPhone);
  expect(state.cases).toHaveLength(1);
  const inspection = emptyInspection(seeds.first.customerPhone);
  inspection.checkpoints.push({ n: 1, spanCursor: 0, state, error: null });
  const row = inspectionTimeline(inspection).find((r) => r.kind === 'context');
  expect(row?.detail).toEqual({
    caseId: seeds.first.caseFileId,
    revision: state.cases[0]!.revision,
    file: state.cases[0]!.file,
  });
});

it('attributes pre-job references through recorded conversation events', async () => {
  const b = seeds.first;
  const conversationId = randomUUID();
  const turnId = randomUUID();
  const exceptionId = randomUUID();
  const bridgeId = randomUUID();
  const documentId = randomUUID();
  const callDocumentId = randomUUID();
  await withBusiness(database.db, { businessId: b.businessId }, async (scope) => {
    await scope.tx
      .insert(schema.conversations)
      .values({ id: conversationId, businessId: b.businessId, partyId: b.parties.customer });
    await appendEvent(scope, {
      type: 'conversation.opened',
      subjectId: conversationId,
      actor: 'system:test',
      payload: { partyId: b.parties.customer },
      idempotencyKey: conversationId,
    });
    await scope.tx.insert(schema.turns).values({
      id: turnId,
      businessId: b.businessId,
      conversationId,
      direction: 'inbound',
      channel: 'whatsapp',
      status: 'received',
      body: 'Hello',
      retentionClass: 'conversation',
    });
    await appendEvent(scope, {
      type: 'turn.recorded',
      subjectId: turnId,
      actor: 'system:test',
      payload: { conversationId, direction: 'inbound', channel: 'whatsapp' },
      idempotencyKey: turnId,
    });
    await scope.tx.insert(schema.exceptions).values({
      id: exceptionId,
      businessId: b.businessId,
      conversationId,
      kind: 'receipt_to_check',
      reason: 'receipt',
      urgency: 10,
      context: {},
      publicKey: exceptionId,
      raisedAt: new Date(),
      raisedBy: 'system:test',
    });
    await appendEvent(scope, {
      type: 'exception.raised',
      subjectId: exceptionId,
      actor: 'system:test',
      payload: {
        conversationId,
        kind: 'receipt_to_check',
        reason: 'receipt',
        urgency: 10,
        assignee: 'desk',
      },
      idempotencyKey: exceptionId,
    });
    for (const id of [documentId, callDocumentId]) {
      await scope.tx.insert(schema.documents).values({
        id,
        businessId: b.businessId,
        kind: 'call_recording',
        storageKey: id,
        durability: 'local_only',
        retentionClass: 'conversation',
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        subjectId: id,
        actor: 'system:test',
        payload: { kind: 'call_recording' },
        idempotencyKey: id,
      });
    }
    await scope.tx.insert(schema.bridgeCalls).values({
      id: bridgeId,
      businessId: b.businessId,
      conversationId,
      direction: 'inbound',
      status: 'completed',
      whisper: 'Test call',
      recordingDocumentId: documentId,
    });
    await appendEvent(scope, {
      type: 'bridge.opened',
      subjectId: bridgeId,
      actor: 'system:test',
      payload: { direction: 'inbound', status: 'completed' },
      idempotencyKey: bridgeId,
    });
    await scope.tx
      .update(schema.calls)
      .set({ recordingDocumentId: callDocumentId, conversationId })
      .where(eq(schema.calls.id, b.callId));
    await appendEvent(scope, {
      type: 'call.recording_attached',
      subjectId: b.callId,
      actor: 'system:test',
      payload: { documentId: callDocumentId },
      idempotencyKey: `recording-attached:${callDocumentId}`,
    });
  });
  const variants = [
    ['greeting.follow_up', { turnId }],
    ['communication.stop_resume_check', { turnId, consentId: b.consentId }],
    [
      'communication.confirm_preference',
      { turnId, jobId: null, consentId: b.consentId, contactRevision: '1', scopeVersion: null },
    ],
    ['masked.relay', { turnId }],
    ['call.remind', { exceptionId }],
    ['call.ben_missed', { bridgeId }],
    ['call.recording.store', { documentId }],
    ['call.recording.store', { documentId: callDocumentId }],
  ] as const;
  for (const [type, payload] of variants) {
    const trace = new TraceCollector(Infinity);
    const failure = new Error('pre-job failure');
    const handler = vi.fn(async (): Promise<unknown> => {
      throw failure;
    });
    const handlers = tracedQueue({ [type]: handler } as unknown as QueueHandlers, database.db, trace);
    const run = handlers[type] as (work: QueueWork, now: Date) => Promise<unknown>;
    const work = { id: randomUUID(), businessId: b.businessId, type, payload, attempt: 1 } as QueueWork;
    const now = new Date();
    await expect(run(work, now)).rejects.toBe(failure);
    expect(handler).toHaveBeenCalledExactlyOnceWith(work, now);
    const state = await inspectState(database.db, b.businessId, b.customerPhone);
    expect(conversationSpans(trace.since(), state, b.customerPhone)).toHaveLength(1);
    expect(trace.since()[0]?.eventId).toBeDefined();
    handler.mockImplementationOnce(async () => 'completed');
    await expect(run(work, now)).resolves.toBe('completed');
    expect(conversationSpans(trace.since(), state, b.customerPhone)).toHaveLength(2);
    await expect(run({ ...work, businessId: seeds.second.businessId }, now)).rejects.toBe(failure);
    expect(trace.since().at(-1)?.eventId).toBeUndefined();
    expect(trace.since().at(-1)?.caseId).toBeUndefined();
  }
});

it.each([false, true])('refreshes completed spans with unchanged state (failure: %s)', async (fails) => {
  const trace = new TraceCollector(Infinity);
  const inspection = emptyInspection(seeds.first.customerPhone);
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const operation = withTrace(trace, () =>
    span(
      'workflow',
      'asynchronous no-op',
      async () => {
        await waiting;
        if (fails) throw new Error('no-op failed');
        return 'completed';
      },
      { metadata: { caseId: seeds.first.caseFileId } },
    ),
  );
  const result = operation.catch((error: unknown) => error);
  await captureInspection(inspection, database.db, seeds.first.businessId, trace);
  const cursor = trace.cursor;
  const checkpoints = inspection.checkpoints.length;
  expect(inspection.spans).toHaveLength(0);
  finish();
  await result;
  await captureInspection(inspection, database.db, seeds.first.businessId, trace);
  expect(trace.cursor).toBe(cursor);
  expect(inspection.checkpoints).toHaveLength(checkpoints);
  expect(inspection.spans).toHaveLength(1);
  expect(inspection.spans[0]?.error).toBe(fails ? 'threw: no-op failed' : null);
  expect(inspectionTimeline(inspection).some((r) => r.title === 'asynchronous no-op')).toBe(true);
  expect(inspectionMarkdown(inspection)).toContain('asynchronous no-op');
  expect(JSON.parse(JSON.stringify(inspection)).spans).toHaveLength(1);
});

it('refreshes collector loss coverage when spans finish without a new cursor', async () => {
  const trace = new TraceCollector(1);
  const inspection = emptyInspection(seeds.first.customerPhone);
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const work = withTrace(trace, () =>
    span('workflow', 'parent', () => span('tool', 'child', () => waiting), {
      metadata: { caseId: seeds.first.caseFileId },
    }),
  );
  await captureInspection(inspection, database.db, seeds.first.businessId, trace);
  const cursor = trace.cursor;
  expect(inspection.coverage.complete).toBe(true);
  finish();
  await work;
  await captureInspection(inspection, database.db, seeds.first.businessId, trace);
  expect(trace.cursor).toBe(cursor);
  expect(inspection.checkpoints).toHaveLength(1);
  expect(inspection.coverage).toMatchObject({ complete: false, droppedSpans: 1 });
});
