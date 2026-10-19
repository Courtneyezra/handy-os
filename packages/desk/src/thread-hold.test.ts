/**
 * A person holding a thread: the flag and its event are written together, a repeat changes nothing,
 * only a person takes or releases a thread, and the database refuses a flag with nobody holding it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentActor, partyActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { eq } from 'drizzle-orm';
import { releaseThread, takeThread, threadHold, threadHoldOfParty } from './thread-hold';

let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const events = (conversationId: string) =>
  t.admin<{ type: string; actor: string; payload: unknown; job_id: string | null }>(
    `select type, actor, payload, job_id from events where subject_id = $1 and type like 'human.%' order by seq`,
    [conversationId],
  );

describe('holding a thread', () => {
  it('records who took it and who released it, once each', async () => {
    const b = seeded.first;
    const ben = partyActor(b.parties.operator);
    const change = { conversationId: b.conversationId, by: ben, caseFileId: b.caseFileId, jobId: b.jobId };
    expect(await withBusiness(t.db, b, (s) => threadHold(s, b.conversationId))).toEqual({
      held: false,
      by: null,
    });
    expect(
      await withBusiness(t.db, b, (s) => takeThread(s, { ...change, idempotencyKey: 'take-1' })),
    ).toEqual({ changed: true, from: null });
    // Taken again by the same person: nothing changes and nothing more is recorded.
    expect(
      await withBusiness(t.db, b, (s) => takeThread(s, { ...change, idempotencyKey: 'take-2' })),
    ).toEqual({ changed: false, from: ben });
    expect(await withBusiness(t.db, b, (s) => threadHoldOfParty(s, b.parties.customer))).toEqual({
      held: true,
      by: ben,
    });
    expect(
      await withBusiness(t.db, b, (s) => releaseThread(s, { ...change, idempotencyKey: 'release-1' })),
    ).toEqual({ changed: true, from: ben });
    expect(
      await withBusiness(t.db, b, (s) => releaseThread(s, { ...change, idempotencyKey: 'release-2' })),
    ).toEqual({ changed: false, from: null });
    expect(await events(b.conversationId)).toEqual([
      { type: 'human.took_thread', actor: ben, payload: { caseFileId: b.caseFileId }, job_id: b.jobId },
      { type: 'human.released_thread', actor: ben, payload: { caseFileId: b.caseFileId }, job_id: b.jobId },
    ]);
  });

  it('passes a held thread to the next person who takes it', async () => {
    const b = seeded.second;
    const ben = partyActor(b.parties.operator);
    const handyman = partyActor(b.parties.contractor);
    await withBusiness(t.db, b, (s) =>
      takeThread(s, { conversationId: b.conversationId, by: ben, idempotencyKey: 'pass-1' }),
    );
    expect(
      await withBusiness(t.db, b, (s) =>
        takeThread(s, { conversationId: b.conversationId, by: handyman, idempotencyKey: 'pass-2' }),
      ),
    ).toEqual({ changed: true, from: ben });
    expect(await withBusiness(t.db, b, (s) => threadHold(s, b.conversationId))).toEqual({
      held: true,
      by: handyman,
    });
    await withBusiness(t.db, b, (s) =>
      releaseThread(s, { conversationId: b.conversationId, by: handyman, idempotencyKey: 'pass-3' }),
    );
  });

  it('refuses an agent, a conversation of another business, and a flag nobody holds', async () => {
    const b = seeded.first;
    await expect(
      withBusiness(t.db, b, (s) =>
        takeThread(s, { conversationId: b.conversationId, by: agentActor('lead'), idempotencyKey: 'x' }),
      ),
    ).rejects.toThrow('only a person takes a thread');
    await expect(
      withBusiness(t.db, b, (s) =>
        takeThread(s, {
          conversationId: seeded.second.conversationId,
          by: partyActor(b.parties.operator),
          idempotencyKey: 'y',
        }),
      ),
    ).rejects.toThrow(/no conversation/);
    expect(
      await failure(
        t.admin(`update conversations set human_holds_thread = true where id = $1`, [b.conversationId]),
      ),
    ).toMatch(/conversations_thread_hold_check/);
    const [row] = await withBusiness(t.db, b, (s) =>
      s.tx
        .select({ held: schema.conversations.humanHoldsThread })
        .from(schema.conversations)
        .where(eq(schema.conversations.id, b.conversationId)),
    );
    expect(row?.held).toBe(false);
  });
});
