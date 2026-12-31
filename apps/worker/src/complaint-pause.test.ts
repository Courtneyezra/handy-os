/**
 * Intent: HAO-1774 part operate-live. Through the worker's own sweep, a chat held for a complaint goes
 * quiet (the desk's replies are paused through the conversation's control, which the one gate honours)
 * and goes back to the desk when the complaint closes, and a chat Ben took over by hand is never
 * given back by the sweep.
 */
import { partyActor, systemActor } from '@handy-os/contracts';
import { conversationControl, setConversationControl } from '@handy-os/comms';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseComplaint, resolveException } from '@handy-os/desk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sweepOwnersThenCommitments } from './job-owners';

const NOW = new Date('2026-12-30T10:00:00Z');
const by = systemActor('complaint-pause-test');

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

const sweep = (at: Date) =>
  sweepOwnersThenCommitments(t.db, seeded.first, {
    now: at,
    onError: (error) => {
      throw error;
    },
  });
const control = () =>
  withBusiness(t.db, seeded.first, (scope) => conversationControl(scope, seeded.first.conversationId));
const complain = (at: Date) =>
  withBusiness(t.db, seeded.first, (scope) =>
    raiseComplaint(scope, {
      jobId: seeded.first.jobId,
      conversationId: seeded.first.conversationId,
      subjectId: seeded.first.jobId,
      by,
      at,
    }),
  );
const settle = (at: Date) =>
  withBusiness(t.db, seeded.first, (scope) =>
    resolveException(scope, {
      key: `complaint:${seeded.first.jobId}`,
      resolution: 'cleared',
      by: partyActor(seeded.first.parties.operator),
      note: 'Spoke to them.',
      at,
    }),
  );

describe('the sweep and a complaint', () => {
  it('pauses the chat while the complaint is open, and gives it back when it closes', async () => {
    expect((await control()).control).toBe('desk');
    await complain(NOW);
    await sweep(NOW);
    expect(await control()).toMatchObject({ control: 'human', by: 'system:commitments' });
    // A second sweep changes nothing.
    await sweep(new Date(NOW.getTime() + 60_000));
    const events = await t.admin<{ n: string }>(
      `select count(*) as n from events where type = 'conversation.control_changed' and subject_id = $1`,
      [seeded.first.conversationId],
    );
    expect(Number(events[0]!.n)).toBe(1);

    await settle(new Date(NOW.getTime() + 120_000));
    await sweep(new Date(NOW.getTime() + 120_000));
    expect((await control()).control).toBe('desk');
  });

  it('never gives back a chat a person took over by hand', async () => {
    const later = new Date(NOW.getTime() + 3_600_000);
    await withBusiness(t.db, seeded.first, (scope) =>
      setConversationControl(scope, {
        conversationId: seeded.first.conversationId,
        control: 'human',
        by: partyActor(seeded.first.parties.operator),
        at: later,
      }),
    );
    await complain(later);
    await sweep(later);
    await settle(new Date(later.getTime() + 60_000));
    await sweep(new Date(later.getTime() + 60_000));
    expect(await control()).toMatchObject({
      control: 'human',
      by: `party:${seeded.first.parties.operator}`,
    });
  });
});
