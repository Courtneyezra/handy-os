import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { TraceCollector, span, withTrace } from '@handy-os/telemetry';
import type { QueueHandlers, QueueWork } from '@handy-os/worker';
import {
  conversationSpans,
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
