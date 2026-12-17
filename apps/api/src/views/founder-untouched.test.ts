/**
 * Intent: HAO-1117, "the founder's week leads with the share of paid jobs nobody touched, and each
 * touched job opens with who touched it and why", with HAO-1265's fit: a job counts when its invoice
 * is paid in the week (a deposit alone does not), and a card, a person taking the conversation or a
 * person's own reply counts only when it came before that payment, each made through the desk's real
 * commands; any other paid job is untouched.
 */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentActor, partyActor, systemActor } from '@handy-os/contracts';
import { attributeTurnToJob, customerInputSequence, receiveMessage, sendMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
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
    // The seed has a paid job of its own in the week; the figures are read against it.
    const { week: before } = await withBusiness(t.db, seeded.first, (scope) => founderView(scope, now));
    const sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', inWeek);
    const providers = createFakeProviders();
    const operator = partyActor(seeded.first.parties.operator);

    // The customer writes at the real time: the gate's 24-hour window is read from the real clock.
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
        { now: () => new Date() },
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
    const lastMinute = new Date(week.end.getTime() - 60_000);
    const pay = (type: 'invoice.paid' | 'checkout.paid', jobId: string, at: Date) =>
      withBusiness(t.db, seeded.first, (scope) =>
        appendEvent(scope, {
          type,
          actor: systemActor('test'),
          subjectId: randomUUID(),
          jobId,
          payload: type === 'checkout.paid' ? { invoiceId: randomUUID(), paymentId: randomUUID() } : {},
          idempotencyKey: `test:${type}:${jobId}`,
          occurredAt: at,
        }),
      );
    const paid = (jobId: string, at = lastMinute) => pay('invoice.paid', jobId, at);

    const clean = await job('Hang a shelf');
    const carded = await job('Mend a fence');
    const taken = await job('Fix a tap');
    const replied = await job('Oil a hinge');
    const earlier = await job('Seal a sill');
    const unpaid = await job('Paint a door');
    const deposit = await job('Re-hang a gate');
    const late = await job('Rehang a cupboard');
    for (const one of [clean, carded, taken, replied]) await paid(one.jobId);
    // Only its deposit is paid, so it is not a fully paid job of the week.
    await pay('checkout.paid', deposit.jobId, lastMinute);
    // A card raised after its final payment is no reason the job needed anyone before it.
    const settledAt = new Date(inWeek.getTime() + 60 * 60_000);
    await paid(late.jobId, settledAt);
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
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseComplaint(scope, {
        conversationId: late.conversationId,
        subjectId: randomUUID(),
        by: systemActor('test'),
        at: new Date(settledAt.getTime() + 60 * 60_000),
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
    expect(sent).toMatchObject({ outcome: 'sent' });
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
    const ours = new Set(
      [clean, carded, taken, replied, earlier, unpaid, deposit, late].map((one) => one.jobId),
    );
    expect(figures.untouched.numerator - before.untouched.numerator).toBe(2);
    expect(figures.untouched.denominator - before.untouched.denominator).toBe(5);
    expect(
      figures.untouched.jobs
        .filter((row) => ours.has(row.jobId))
        .map((row) => row.title)
        .sort(),
    ).toEqual(['Hang a shelf', 'Rehang a cupboard']);
    expect(
      figures.touched
        .filter((row) => ours.has(row.jobId))
        .map((row) => [row.title, row.touches])
        .sort(),
    ).toEqual([
      ['Fix a tap', [{ by: 'person', why: 'took_thread' }]],
      ['Mend a fence', [{ by: 'card', why: 'complaint', reason: 'complaint' }]],
      ['Oil a hinge', [{ by: 'person', why: 'replied' }]],
    ]);
  });
});

/** The week's paid jobs, read against what the seed already holds. */
describe('the founder’s untouched share, job by job', () => {
  const now = new Date(Date.now() + 7 * 24 * 60 * 60_000);
  const week = lastClosedWeek(now);
  const hours = (n: number) => new Date(week.start.getTime() + n * 60 * 60_000);
  const operator = () => partyActor(seeded.first.parties.operator);
  let sam: string;
  let sequence = 800;

  const figures = async () =>
    (await withBusiness(t.db, seeded.first, (scope) => founderView(scope, now))).week;
  const titles = (rows: { title: string }[]) => rows.map((row) => row.title).sort();

  /** A job on a customer's chat: the chat's number is reused to put two jobs on one conversation. */
  const job = async (title: string, options: { phone?: string; createdAt?: Date } = {}) => {
    sam ??= await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', hours(1));
    sequence += 1;
    const arrived = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: options.phone ?? `+447700900${sequence}`,
        to: seeded.first.businessPhone,
        body: 'Could you price this for me?',
        providerMessageId: randomUUID(),
      },
      { now: () => new Date() },
    );
    if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
    const quote = await seedQuoteFixture(t.db, seeded.first, {
      handyman: sam,
      title,
      customer: arrived.partyId,
    });
    await withBusiness(t.db, seeded.first, async (scope) => {
      await attributeTurnToJob(scope, {
        turnId: arrived.turnId,
        jobId: quote.jobId,
        by: systemActor('test'),
      });
      if (options.createdAt) {
        await scope.tx
          .update(schema.jobs)
          .set({ createdAt: options.createdAt })
          .where(eq(schema.jobs.id, quote.jobId));
        await appendEvent(scope, {
          type: 'job.stage_changed',
          actor: systemActor('test'),
          subjectId: quote.jobId,
          jobId: quote.jobId,
          payload: { from: 'quoted', to: 'quoted' },
          idempotencyKey: `test:created:${quote.jobId}`,
        });
      }
    });
    return { ...quote, ...arrived, phone: options.phone ?? `+447700900${sequence}` };
  };

  const settle = (type: 'invoice.paid' | 'invoice.extended', jobId: string, at: Date, balance = 0) =>
    withBusiness(t.db, seeded.first, (scope) =>
      appendEvent(scope, {
        type,
        actor: systemActor('test'),
        subjectId: randomUUID(),
        jobId,
        payload:
          type === 'invoice.paid'
            ? {}
            : { jobId, totalGrossPence: 30_000, vatPence: 5_000, balancePence: balance, cisInScope: false },
        idempotencyKey: `test:${type}:${jobId}:${at.getTime()}`,
        occurredAt: at,
      }),
    );
  const complaint = (job: { jobId?: string; conversationId?: string }, at: Date) =>
    withBusiness(t.db, seeded.first, (scope) =>
      raiseComplaint(scope, {
        ...(job.jobId ? { jobId: job.jobId } : { conversationId: job.conversationId! }),
        subjectId: randomUUID(),
        by: systemActor('test'),
        at,
      }),
    );

  // A returning customer keeps one chat for every job; what Ben did on it for an earlier job is not
  // this job's touch (founder's approved figure: job by job).
  it('leaves a returning customer’s new job untouched by Ben taking the chat for an earlier one', async () => {
    const before = await figures();
    const earlier = await job('Fit a latch', { createdAt: hours(-72) });
    const later = await job('Fit a bolt', { phone: earlier.phone, createdAt: hours(-24) });
    expect(later.conversationId).toBe(earlier.conversationId);
    await withBusiness(t.db, seeded.first, (scope) =>
      threadHolds.take(scope, {
        conversationId: earlier.conversationId,
        by: operator(),
        at: hours(-60),
        idempotencyKey: randomUUID(),
      }),
    );
    await settle('invoice.paid', later.jobId, hours(100));
    const after = await figures();
    expect(after.untouched.denominator - before.untouched.denominator).toBe(1);
    expect(titles(after.untouched.jobs).filter((title) => title === 'Fit a bolt')).toEqual(['Fit a bolt']);
    expect(after.touched.map((row) => row.title)).not.toContain('Fit a bolt');
  });

  // Two jobs on one chat both paid in the week: a card raised between them is the earlier job's.
  it('gives each of two paid jobs on one chat only the touches that came while it was the chat’s job', async () => {
    const before = await figures();
    const first = await job('Hang a mirror', { createdAt: hours(-72) });
    const second = await job('Hang a picture', { phone: first.phone, createdAt: hours(-24) });
    await complaint({ conversationId: first.conversationId }, hours(-48));
    await settle('invoice.paid', first.jobId, hours(90));
    await settle('invoice.paid', second.jobId, hours(100));
    const touched = (await figures()).touched;
    expect(touched.filter((row) => row.title === 'Hang a mirror').map((row) => row.touches)).toEqual([
      [{ by: 'card', why: 'complaint', reason: 'complaint' }],
    ]);
    expect(touched.map((row) => row.title)).not.toContain('Hang a picture');

    // A turn moved to another job after the week closed changes none of it.
    await withBusiness(t.db, seeded.first, (scope) =>
      attributeTurnToJob(scope, {
        turnId: second.turnId,
        jobId: first.jobId,
        by: systemActor('test'),
        selected: true,
      }),
    );
    const again = await figures();
    expect(again.touched.map((row) => row.title)).not.toContain('Hang a picture');
    expect(again.untouched.denominator - before.untouched.denominator).toBe(2);
  });

  // An invoice paid upfront and reopened by added work is fully paid only at its last payment.
  it('counts a job at its final payment, and not while added work is still owed', async () => {
    const before = await figures();
    const settled = await job('Mend a gate');
    const owing = await job('Mend a shed');
    await settle('invoice.paid', settled.jobId, hours(2));
    await settle('invoice.extended', settled.jobId, hours(3), 8_000);
    await complaint({ jobId: settled.jobId }, hours(4));
    await settle('invoice.paid', settled.jobId, hours(5));
    await settle('invoice.paid', owing.jobId, hours(2));
    await settle('invoice.extended', owing.jobId, hours(3), 8_000);
    const after = await figures();
    expect(after.untouched.denominator - before.untouched.denominator).toBe(1);
    expect(
      after.touched
        .filter((row) => row.title === 'Mend a gate')
        .map((row) => row.touches.map((one) => one.why)),
    ).toEqual([['complaint']]);
    expect(titles(after.untouched.jobs)).not.toContain('Mend a shed');
    expect(after.touched.map((row) => row.title)).not.toContain('Mend a shed');
  });
});
