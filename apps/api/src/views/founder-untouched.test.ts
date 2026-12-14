/**
 * Intent: HAO-1117, "the founder's week leads with the share of paid jobs nobody touched, and each
 * touched job opens with who touched it and why". A job paid for in the week is touched by a card
 * on it or its conversation, a person taking the conversation, or a person's own reply, each made
 * through the desk's real commands; any other paid job is untouched.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentActor, partyActor, systemActor } from '@handy-os/contracts';
import { attributeTurnToJob, customerInputSequence, receiveMessage, sendMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { appendEvent, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseComplaint, threadHolds } from '@handy-os/desk';
import { seedFixtureHandyman, seedQuoteFixture } from '../quote-fixtures';
import { founderView } from './founder';
import { lastClosedWeek } from './london';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

let callers = 0;
describe('the founder’s share of paid jobs nobody touched', () => {
  it('counts a paid job touched by a card, a person taking the chat or replying, and no other', async () => {
    // The gate stamps a reply with the real clock, so the closed week asked for is the one holding it.
    const now = new Date(Date.now() + 7 * 24 * 60 * 60_000);
    const week = lastClosedWeek(now);
    const inWeek = new Date(week.start.getTime() + 60 * 60_000);
    const sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', inWeek);
    const providers = createFakeProviders();
    const operator = partyActor(seeded.first.parties.operator);

    /** A job whose customer wrote in: the chat is linked to the job as the desk links it. */
    const job = async (title: string) => {
      callers += 1;
      const arrived = await receiveMessage(
        t.db,
        seeded.first,
        {
          channel: 'whatsapp',
          from: `+447700900${700 + callers}`,
          to: seeded.first.businessPhone,
          body: 'Could you price this for me?',
          providerMessageId: randomUUID(),
        },
        { now: () => inWeek },
      );
      if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
      const quote = await seedQuoteFixture(t.db, seeded.first, {
        handyman: sam,
        title,
        customer: arrived.partyId,
      });
      await withBusiness(t.db, seeded.first, (scope) =>
        attributeTurnToJob(scope, { turnId: arrived.turnId, jobId: quote.jobId, by: systemActor('test') }),
      );
      return { ...quote, ...arrived };
    };
    const paid = (jobId: string, at = inWeek) =>
      withBusiness(t.db, seeded.first, (scope) =>
        appendEvent(scope, {
          type: 'checkout.paid',
          actor: systemActor('test'),
          subjectId: randomUUID(),
          jobId,
          payload: { invoiceId: randomUUID(), paymentId: randomUUID() },
          idempotencyKey: `test:paid:${jobId}`,
          occurredAt: at,
        }),
      );

    const clean = await job('Hang a shelf');
    const carded = await job('Mend a fence');
    const taken = await job('Fix a tap');
    const replied = await job('Oil a hinge');
    const earlier = await job('Seal a sill');
    const unpaid = await job('Paint a door');
    for (const one of [clean, carded, taken, replied]) await paid(one.jobId);
    await paid(earlier.jobId, new Date(week.start.getTime() - 24 * 60 * 60_000));

    // A card on the conversation, raised before it had a job.
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseComplaint(scope, {
        conversationId: carded.conversationId,
        subjectId: randomUUID(),
        by: systemActor('test'),
        at: inWeek,
      }),
    );
    // The desk's Take thread command names the conversation, not the job.
    await withBusiness(t.db, seeded.first, (scope) =>
      threadHolds.take(scope, {
        conversationId: taken.conversationId,
        by: operator,
        at: inWeek,
        idempotencyKey: randomUUID(),
      }),
    );
    // A person's own reply, as the desk sends it.
    const sent = await sendMessage(
      t.db,
      seeded.first,
      {
        preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
          customerInputSequence(scope, replied.partyId),
        ),
        sender: 'desk.human_reply',
        approver: operator,
        toPartyId: replied.partyId,
        channel: 'whatsapp',
        body: 'I can help with that hinge.',
        idempotencyKey: `untouched-reply:${replied.jobId}`,
      },
      { providers },
    );
    expect(sent.outcome).toBe('sent');
    // The agent answering the customer is not a touch.
    await sendMessage(
      t.db,
      seeded.first,
      {
        preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
          customerInputSequence(scope, clean.partyId),
        ),
        sender: 'agent.desk',
        approver: agentActor('desk'),
        toPartyId: clean.partyId,
        channel: 'whatsapp',
        body: 'Thanks for your enquiry.',
        idempotencyKey: `untouched-agent:${clean.jobId}`,
        runId: randomUUID(),
      },
      { providers },
    );

    const { week: figures } = await withBusiness(t.db, seeded.first, (scope) => founderView(scope, now));
    const ours = new Set([clean, carded, taken, replied, earlier, unpaid].map((one) => one.jobId));
    expect(figures.untouched.numerator).toBe(1);
    expect(figures.untouched.denominator).toBe(4);
    expect(figures.untouched.jobs.filter((row) => ours.has(row.jobId))).toEqual([
      { jobId: clean.jobId, title: 'Hang a shelf' },
    ]);
    expect(
      figures.touched
        .filter((row) => ours.has(row.jobId))
        .map((row) => [row.title, row.touches])
        .sort(),
    ).toEqual([
      ['Fix a tap', [{ by: 'person', why: 'took_thread' }]],
      ['Mend a fence', [{ by: 'card', why: 'complaint' }]],
      ['Oil a hinge', [{ by: 'person', why: 'replied' }]],
    ]);
  });
});
