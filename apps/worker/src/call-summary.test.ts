/**
 * The short summary of a stored call (HAO-269 change 6): written once beside its transcript, never
 * into an event, and a request that fails leaves the call readable.
 */
import { randomUUID } from 'node:crypto';
import { FakeModelClient } from '@handy-os/agents/testing';
import { ensureConversation } from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createParty } from '@handy-os/identity';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { summariseCall } from './call-summary';

const now = new Date('2026-10-09T10:00:00Z');
const by = systemActor('test');
const transcript =
  '[Customer]: The kitchen tap is dripping into the cupboard.\n[Handyman]: I can come on Thursday morning.\n[Customer]: Thursday is fine.';
const summary = 'The kitchen tap is dripping into the cupboard. A visit on Thursday morning was agreed.';
let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

async function storedCall() {
  return withBusiness(t.db, seeded.first, async (scope) => {
    const partyId = await createParty(scope, { displayName: 'Priya Testwell', createdFrom: 'staff', by });
    const { conversationId } = await ensureConversation(scope, partyId, by);
    const id = randomUUID();
    await scope.tx.insert(schema.turns).values({
      id,
      businessId: scope.businessId,
      conversationId,
      direction: 'inbound',
      channel: 'call',
      status: 'received',
      body: transcript,
      retentionClass: 'conversation',
      occurredAt: now,
    });
    await appendEvent(scope, {
      type: 'turn.recorded',
      actor: by,
      subjectId: id,
      payload: { conversationId, direction: 'inbound', channel: 'call' },
      idempotencyKey: `turn.recorded:${id}`,
    });
    return id;
  });
}

const stored = async (turnId: string) =>
  (
    await t.admin<{ body: string; call_summary: string | null }>(
      'select body, call_summary from turns where id = $1',
      [turnId],
    )
  )[0];
const recorded = (turnId: string) =>
  t.admin<{ payload: unknown }>(
    `select payload from events where type = 'turn.call_summarised' and subject_id = $1`,
    [turnId],
  );

describe('summarising a stored call', () => {
  it('asks once, keeps two sentences beside the transcript and keeps them out of the event', async () => {
    const turnId = await storedCall();
    const client = new FakeModelClient({
      specialist: () => ({ summary: `${summary} They said goodbye.` }),
    });
    expect(await summariseCall(t.db, seeded.first, turnId, { client, now })).toBe('written');
    expect(await summariseCall(t.db, seeded.first, turnId, { client, now })).toBe('skipped');
    expect(client.calls.map((call) => call.user)).toEqual([transcript]);
    expect(await stored(turnId)).toEqual({ body: transcript, call_summary: summary });
    const events = await recorded(turnId);
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events[0]!.payload)).not.toContain('tap');
  });

  it.each([
    ['the provider does not answer', { error: 'overloaded', status: 529 }, 'throws'],
    ['the model declines', { refused: true }, 'gave_up'],
    ['the answer is unusable', { summary: '   ' }, 'gave_up'],
  ])('leaves the call readable when %s', async (_, answer, ending) => {
    const turnId = await storedCall();
    const client = new FakeModelClient({ specialist: () => answer });
    const asked = summariseCall(t.db, seeded.first, turnId, { client, now });
    // A provider failure is thrown so the queue tries again; the others would only repeat.
    if (ending === 'throws') await expect(asked).rejects.toThrow('got no answer');
    else expect(await asked).toBe(ending);
    expect(await stored(turnId)).toEqual({ body: transcript, call_summary: null });
    expect(await recorded(turnId)).toEqual([]);
  });

  it('writes nothing when the words are removed while the model reads them', async () => {
    const turnId = await storedCall();
    const client = new FakeModelClient({
      specialist: async () => {
        await withBusiness(t.db, seeded.first, async (scope) => {
          await scope.tx
            .update(schema.turns)
            .set({ body: '', redactedAt: now })
            .where(eq(schema.turns.id, turnId));
          await appendEvent(scope, {
            type: 'turn.redacted',
            actor: by,
            subjectId: turnId,
            payload: { reason: 'retention' },
            idempotencyKey: `turn.redacted:${turnId}`,
          });
        });
        return { summary };
      },
    });
    expect(await summariseCall(t.db, seeded.first, turnId, { client, now })).toBe('skipped');
    expect(await stored(turnId)).toEqual({ body: '', call_summary: null });
  });
});
