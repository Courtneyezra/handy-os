/**
 * A message that names neither of a customer's live jobs (ruling 277): while the desk has asked the
 * customer which job it is about, a message needing no scope review waits for their answer and is not
 * on Ben's desk; an unanswered one reaches him after a day.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { holdForWhichJob, receiveMessage, sendMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { DEFAULT_FIXED_LINES } from '@handy-os/desk';
import { messagesForWhichJob, WHICH_JOB_ANSWER_WAIT_MS } from './desk';

const NOW = new Date('2026-10-26T10:00:00Z');
const by = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

/** A message from a customer, held between their jobs as the case router holds one it cannot place. */
async function heldMessage(from: string, body: string) {
  const arrival = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from,
      to: seeded.first.businessPhone,
      providerMessageId: `which-job-${randomUUID()}`,
      body,
    },
    { now: () => NOW },
  );
  if (arrival.outcome !== 'recorded') throw new Error('turn not recorded');
  await withBusiness(t.db, seeded.first, (scope) =>
    holdForWhichJob(scope, { turnIds: [arrival.turnId], jobIds: [seeded.first.jobId], by }),
  );
  return arrival;
}

const onBensDesk = (turnId: string, at: Date) =>
  withBusiness(t.db, seeded.first, async (scope) =>
    (await messagesForWhichJob(scope, at)).filter((item) => item.kind === 'held' && item.turnId === turnId),
  );

describe('the which-job card waits while the customer is asked (ruling 277)', () => {
  it('keeps an asked message off his desk for a day, then puts it there', async () => {
    const arrival = await heldMessage('+447700900271', 'Is it still on for Thursday?');
    const [card] = await onBensDesk(arrival.turnId, NOW);
    // The hold is as old as its event, written when the test runs.
    const since = Date.parse(card!.since);
    const sent = await sendMessage(
      t.db,
      seeded.first,
      {
        sender: 'system.case_router',
        preparedThrough: arrival.turnId,
        approver: systemActor('case_router'),
        toPartyId: arrival.partyId,
        channel: 'whatsapp',
        body: DEFAULT_FIXED_LINES.which_job,
        idempotencyKey: `case_question:${arrival.turnId}`,
      },
      { providers: createFakeProviders(), now: () => new Date(NOW.getTime() + 1000) },
    );
    expect(sent.outcome).toBe('sent');
    expect(await onBensDesk(arrival.turnId, new Date(since + 60_000))).toEqual([]);
    expect(await onBensDesk(arrival.turnId, new Date(since + WHICH_JOB_ANSWER_WAIT_MS))).toHaveLength(1);
  });

  it('puts a message nobody asked about on his desk at once', async () => {
    const arrival = await heldMessage('+447700900272', 'Something is wrong with the job.');
    expect(await onBensDesk(arrival.turnId, new Date(NOW.getTime() + 60_000))).toHaveLength(1);
  });
});
