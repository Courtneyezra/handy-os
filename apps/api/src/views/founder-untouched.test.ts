/**
 * Intent: HAO-1117, "the founder's week leads with the share of paid jobs nobody touched, and each
 * touched job opens with who touched it and why", with HAO-1265's fit: a job counts when its invoice
 * is finally paid in the week (a deposit alone does not, and added work that reopens a paid invoice
 * waits for its last payment), and a card, a person taking the conversation or a person's own reply
 * counts only when it came before that payment, against the job the conversation was on at that
 * moment, each made through the desk's real commands and the payments through the money service.
 *
 * One chronology: the jobs are linked to their chats at the start of the week, touches follow, and the
 * final payments land in the week's last minutes. Only a desk reply (the gate stamps the real clock)
 * and an invoice's extension (the money service does) take the real time, which lies inside the week.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { agentActor, partyActor, systemActor } from '@handy-os/contracts';
import {
  attributeTurnToJob,
  customerInputSequence,
  linkConversationJob,
  receiveMessage,
  sendMessage,
} from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseComplaint, threadHolds } from '@handy-os/desk';
import { extendInvoice, issueInvoice, pricedLinesOfQuote, type QuotedLine } from '@handy-os/money';
import { newJob, pay } from '@handy-os/money/testing';
import { seedFixtureHandyman, seedQuoteFixture } from '../quote-fixtures';
import { founderView } from './founder';
import { lastClosedWeek } from './london';

let t: TestDatabase;
let seeded: SeededBusinesses;
const MINUTE = 60_000;
// A fixed week, so the run never depends on when it is made: the founder's view is read a week later.
const now = new Date('2026-11-25T12:00:00Z');
const week = lastClosedWeek(now);
const startPlus = (minutes: number) => new Date(week.start.getTime() + minutes * MINUTE);
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  // The writers that stamp the real time (a desk reply through the gate, an invoice's extension) stamp
  // an instant of that week, after the chats are linked and before the final payments.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(startPlus(300));
}, 120_000);
afterAll(async () => {
  vi.useRealTimers();
  await t.close();
});
const lastMinute = new Date(week.end.getTime() - MINUTE);
const TEST = systemActor('test');
const operator = () => partyActor(seeded.first.parties.operator);

const figures = async () => (await withBusiness(t.db, seeded.first, (scope) => founderView(scope, now))).week;
const titles = (rows: { title: string }[]) => rows.map((row) => row.title).sort();
const touchesOf = (rows: { title: string; touches: unknown[] }[], title: string) =>
  rows.filter((row) => row.title === title).map((row) => row.touches);

let sequence = 700;
let sam: string;
/** A job whose customer wrote in. `chat` puts it on a customer's existing conversation, as a returning one's is. */
async function job(
  title: string,
  options: {
    chat?: { phone: string };
    linkedAt?: number;
    link?: boolean;
    attributedAt?: number;
    attribute?: boolean;
    writer?: boolean;
  } = {},
) {
  sam ??= await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', startPlus(1));
  sequence += 1;
  const phone = options.chat?.phone ?? `+447700900${sequence}`;
  const arrived = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: phone,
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
  // The desk attributes a turn after it arrives, and the test may say how long after.
  if (options.attributedAt !== undefined) vi.setSystemTime(startPlus(options.attributedAt));
  // A transaction's clock is fixed when it opens, so the writer's link time is set before it.
  if (options.writer) vi.setSystemTime(startPlus(options.linkedAt ?? 0));
  await withBusiness(t.db, seeded.first, async (scope) => {
    // The call bridge links a chat to a job without attributing any turn, so a job may be link-only.
    if (options.attribute !== false)
      await attributeTurnToJob(scope, {
        turnId: arrived.turnId,
        jobId: quote.jobId,
        by: TEST,
        selected: !!options.chat,
      });
    if (options.link === false) return;
    // The production writer stamps the link with the database's clock, which follows the test's clock.
    if (options.writer) {
      await linkConversationJob(scope, {
        conversationId: arrived.conversationId,
        jobId: quote.jobId,
        by: TEST,
      });
      return;
    }
    // The desk's link of the chat to the job, at the moment the test says the job began.
    await appendEvent(scope, {
      type: 'conversation.job_linked',
      actor: TEST,
      subjectId: arrived.conversationId,
      payload: { jobId: quote.jobId },
      idempotencyKey: `conversation.job_linked:${arrived.conversationId}:${quote.jobId}`,
      jobId: quote.jobId,
      occurredAt: startPlus(options.linkedAt ?? 0),
    });
  });
  return { ...quote, ...arrived, phone };
}

const QUOTE: QuotedLine[] = [
  {
    category: 'plumbing_minor',
    labourPence: 9_000,
    materialsPence: 1_100,
    adjustmentPence: -800,
    vatRateBps: 2000,
  },
];
const EXTRA: QuotedLine = {
  category: 'general_fixing',
  labourPence: 6_000,
  materialsPence: 0,
  adjustmentPence: 0,
  vatRateBps: 2000,
};

/** The customer's invoice for the job, paid in full at `at` through the money service. */
async function invoiceAndPay(jobId: string, at: Date) {
  return withBusiness(t.db, seeded.first, async (scope) => {
    const invoice = await issueInvoice(scope, {
      jobId,
      lines: pricedLinesOfQuote(QUOTE),
      paymentOption: 'pay_in_full',
      by: TEST,
    });
    await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, at);
    return invoice;
  });
}
const complaintOnChat = (conversationId: string, at: Date) =>
  withBusiness(t.db, seeded.first, (scope) =>
    raiseComplaint(scope, { conversationId, subjectId: randomUUID(), by: TEST, at }),
  );

describe('the founder’s share of paid jobs nobody touched', () => {
  it('counts a paid job touched by a card, a person taking the chat or replying, and no other', async () => {
    const before = await figures();
    const providers = createFakeProviders();
    const clean = await job('Hang a shelf');
    const carded = await job('Mend a fence');
    const taken = await job('Fix a tap');
    const replied = await job('Oil a hinge');
    const earlier = await job('Seal a sill');
    const unpaid = await job('Paint a door');
    const late = await job('Rehang a cupboard');
    for (const one of [clean, carded, taken, replied]) await invoiceAndPay(one.jobId, lastMinute);
    // A card raised after its final payment is no reason the job needed anyone before it.
    await invoiceAndPay(late.jobId, startPlus(120));
    await invoiceAndPay(earlier.jobId, new Date(week.start.getTime() - 24 * 60 * MINUTE));
    await complaintOnChat(carded.conversationId, startPlus(60));
    await complaintOnChat(late.conversationId, startPlus(180));
    await withBusiness(t.db, seeded.first, (scope) =>
      threadHolds.take(scope, {
        conversationId: taken.conversationId,
        by: operator(),
        at: startPlus(60),
      }),
    );
    // A person's own reply as the desk sends it, and the agent's, which is no touch.
    for (const [one, sender, approver, body] of [
      [replied, 'desk.human_reply', operator(), 'I can help with that hinge.'],
      [clean, 'agent.desk', agentActor('desk'), 'Thanks for your enquiry.'],
    ] as const) {
      const sent = await sendMessage(
        t.db,
        seeded.first,
        {
          preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
            customerInputSequence(scope, one.partyId),
          ),
          sender,
          approver,
          toPartyId: one.partyId,
          channel: 'whatsapp',
          body,
          idempotencyKey: `untouched-${sender}:${one.jobId}`,
          ...(sender === 'agent.desk' ? { runId: randomUUID() } : {}),
        },
        { providers },
      );
      expect(sent).toMatchObject({ outcome: 'sent' });
    }

    const after = await figures();
    const ours = new Set([clean, carded, taken, replied, earlier, unpaid, late].map((one) => one.jobId));
    expect(after.untouched.numerator - before.untouched.numerator).toBe(2);
    expect(after.untouched.denominator - before.untouched.denominator).toBe(5);
    expect(titles(after.untouched.jobs.filter((row) => ours.has(row.jobId)))).toEqual([
      'Hang a shelf',
      'Rehang a cupboard',
    ]);
    expect(
      after.touched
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

describe('the founder’s untouched share, job by job', () => {
  // A returning customer keeps one chat for every job; what Ben did on it for an earlier job is not
  // this job's touch.
  it('leaves a returning customer’s new job untouched by Ben taking the chat for an earlier one', async () => {
    const before = await figures();
    const earlier = await job('Fit a latch');
    await withBusiness(t.db, seeded.first, (scope) =>
      threadHolds.take(scope, {
        conversationId: earlier.conversationId,
        by: operator(),
        at: startPlus(60),
      }),
    );
    const later = await job('Fit a bolt', { chat: earlier, linkedAt: 120 });
    expect(later.conversationId).toBe(earlier.conversationId);
    await invoiceAndPay(later.jobId, lastMinute);
    const after = await figures();
    expect(after.untouched.denominator - before.untouched.denominator).toBe(1);
    expect(after.untouched.numerator - before.untouched.numerator).toBe(1);
    expect(titles(after.untouched.jobs)).toContain('Fit a bolt');
    expect(titles(after.touched)).not.toContain('Fit a bolt');
  });

  // Two paid jobs on one chat: a card raised between them is the earlier job's, and moving the chat or
  // its turns afterwards, as a later re-link does, changes nothing in a closed week.
  it('gives each of two paid jobs on one chat only the touches that came while it was the chat’s job', async () => {
    const before = await figures();
    const first = await job('Hang a mirror');
    await complaintOnChat(first.conversationId, startPlus(60));
    const second = await job('Hang a picture', { chat: first, linkedAt: 120 });
    await invoiceAndPay(first.jobId, startPlus(180));
    await invoiceAndPay(second.jobId, lastMinute);
    const settled = async () => {
      const after = await figures();
      expect(touchesOf(after.touched, 'Hang a mirror')).toEqual([
        [{ by: 'card', why: 'complaint', reason: 'complaint' }],
      ]);
      expect(titles(after.touched)).not.toContain('Hang a picture');
      expect(titles(after.untouched.jobs)).toContain('Hang a picture');
      expect(after.untouched.denominator - before.untouched.denominator).toBe(2);
    };
    await settled();

    // After the week: the chat goes back to the first job, and the second job's turn moves to it too.
    await withBusiness(t.db, seeded.first, async (scope) => {
      await appendEvent(scope, {
        type: 'conversation.job_linked',
        actor: TEST,
        subjectId: first.conversationId,
        payload: { jobId: first.jobId },
        idempotencyKey: `test:relink:${first.conversationId}`,
        jobId: first.jobId,
        occurredAt: new Date(week.end.getTime() + 60 * MINUTE),
      });
      await attributeTurnToJob(scope, {
        turnId: second.turnId,
        jobId: first.jobId,
        by: TEST,
        selected: true,
      });
    });
    await settled();
    // The first job's own turn moves to the second: the touched job stays touched.
    await withBusiness(t.db, seeded.first, (scope) =>
      attributeTurnToJob(scope, { turnId: first.turnId, jobId: second.jobId, by: TEST, selected: true }),
    );
    await settled();
  });

  // A chat that only its turns tied to the first job, whose second job is linked after the week: the
  // second job's first link must not move the first job's earlier take-over to it.
  it('keeps a touch on the earlier job when the chat’s first recorded link and a move of its turn come after the week', async () => {
    const before = await figures();
    vi.setSystemTime(startPlus(10));
    const first = await job('Replace a latch', { link: false });
    vi.setSystemTime(startPlus(300));
    await complaintOnChat(first.conversationId, startPlus(60));
    await invoiceAndPay(first.jobId, startPlus(180));
    vi.setSystemTime(new Date(week.end.getTime() + 60 * MINUTE));
    try {
      const second = await job('Replace a hasp', { chat: first, link: false });
      await withBusiness(t.db, seeded.first, (scope) =>
        linkConversationJob(scope, { conversationId: first.conversationId, jobId: second.jobId, by: TEST }),
      );
      // After the week the first job's own turn moves to the second job too.
      await withBusiness(t.db, seeded.first, (scope) =>
        attributeTurnToJob(scope, { turnId: first.turnId, jobId: second.jobId, by: TEST, selected: true }),
      );
    } finally {
      vi.setSystemTime(startPlus(300));
    }
    const after = await figures();
    expect(touchesOf(after.touched, 'Replace a latch')).toEqual([
      [{ by: 'card', why: 'complaint', reason: 'complaint' }],
    ]);
    expect(titles(after.untouched.jobs)).not.toContain('Replace a latch');
    expect(after.untouched.denominator - before.untouched.denominator).toBe(1);
  });

  // The chat's job at a touch comes from the turn's own attribution as it stood then, not from a link or
  // a case file made later, and a link taken off the turn before the touch leaves it with no job.
  it('counts a touch by the turn’s attribution before it, and not once that attribution was removed', async () => {
    const before = await figures();
    vi.setSystemTime(startPlus(10));
    const attributed = await job('Fix a gate', { link: false });
    const removed = await job('Fix a door', { link: false });
    vi.setSystemTime(startPlus(300));
    await withBusiness(t.db, seeded.first, (scope) =>
      appendEvent(scope, {
        type: 'turn.job_unattributed',
        actor: TEST,
        subjectId: removed.turnId,
        payload: { jobId: removed.jobId },
        idempotencyKey: `test:unattribute:${removed.turnId}`,
        jobId: removed.jobId,
        occurredAt: startPlus(30),
      }),
    );
    for (const each of [attributed, removed]) {
      await complaintOnChat(each.conversationId, startPlus(60));
      await invoiceAndPay(each.jobId, startPlus(180));
    }
    const after = await figures();
    expect(touchesOf(after.touched, 'Fix a gate')).toEqual([
      [{ by: 'card', why: 'complaint', reason: 'complaint' }],
    ]);
    expect(titles(after.untouched.jobs)).toContain('Fix a door');
    expect(after.untouched.denominator - before.untouched.denominator).toBe(2);
  });

  // A chat tied to the job only after its final payment, though inside the week, lends it no earlier card;
  // and a turn that arrived with no job is not the same as one explicitly taken off its job.
  it('counts a touch by an attribution made before the final payment, never one made after it', async () => {
    const before = await figures();
    vi.setSystemTime(startPlus(10));
    const early = await job('Fix a hinge', { link: false, attributedAt: 100 });
    vi.setSystemTime(startPlus(10));
    const late = await job('Fix a lock', { link: false, attributedAt: 250 });
    vi.setSystemTime(startPlus(300));
    for (const each of [early, late]) {
      await complaintOnChat(each.conversationId, startPlus(60));
      await invoiceAndPay(each.jobId, startPlus(180));
    }
    const after = await figures();
    expect(touchesOf(after.touched, 'Fix a hinge')).toEqual([
      [{ by: 'card', why: 'complaint', reason: 'complaint' }],
    ]);
    expect(titles(after.untouched.jobs)).toContain('Fix a lock');
    expect(after.untouched.denominator - before.untouched.denominator).toBe(2);
  });

  // The chat's earliest evidence names the job, paid or not: a later paid job on the same chat does not
  // inherit an older job's complaint, and a link made after payment, inside the week, takes none.
  it('leaves a later paid job untouched by an earlier unpaid job’s complaint, and by a link made after its payment', async () => {
    const before = await figures();
    vi.setSystemTime(startPlus(10));
    const unpaid = await job('Fix a drain', { link: false });
    vi.setSystemTime(startPlus(100));
    const shared = await job('Fix a pipe', { chat: unpaid, link: false });
    vi.setSystemTime(startPlus(10));
    const linkedLate = await job('Fix a vent', { link: false, attributedAt: 280 });
    vi.setSystemTime(startPlus(250));
    await withBusiness(t.db, seeded.first, (scope) =>
      linkConversationJob(scope, {
        conversationId: linkedLate.conversationId,
        jobId: linkedLate.jobId,
        by: TEST,
      }),
    );
    vi.setSystemTime(startPlus(300));
    // Before any evidence about the chat, so only the earliest one decides whose it was.
    await complaintOnChat(unpaid.conversationId, startPlus(5));
    await complaintOnChat(linkedLate.conversationId, startPlus(5));
    await invoiceAndPay(shared.jobId, startPlus(180));
    await invoiceAndPay(linkedLate.jobId, startPlus(180));
    const after = await figures();
    expect(titles(after.untouched.jobs)).toEqual(expect.arrayContaining(['Fix a pipe', 'Fix a vent']));
    expect(titles(after.touched)).not.toContain('Fix a pipe');
    expect(titles(after.touched)).not.toContain('Fix a vent');
    expect(after.untouched.denominator - before.untouched.denominator).toBe(2);
  });

  // The chat's first job-bearing evidence is a link to job A; the turn naming paid job B arrives later,
  // so a complaint before both is A's, and B stays untouched.
  it('keeps a pre-link complaint with the job the chat was first linked to, not a later job whose turn came after', async () => {
    const before = await figures();
    vi.setSystemTime(startPlus(0));
    const first = await job('Fix a sink', { attribute: false, linkedAt: 8 });
    vi.setSystemTime(startPlus(100));
    const second = await job('Fix a shelf', { chat: first, link: false, attributedAt: 10 });
    vi.setSystemTime(startPlus(300));
    await complaintOnChat(first.conversationId, startPlus(5));
    await invoiceAndPay(second.jobId, startPlus(180));
    const after = await figures();
    expect(titles(after.untouched.jobs)).toContain('Fix a shelf');
    expect(titles(after.touched)).not.toContain('Fix a shelf');
    expect(after.untouched.denominator - before.untouched.denominator).toBe(1);
  });

  // The call bridge links a chat to a job with no turn attributed. Otherwise identical paid jobs differ
  // only in whether that first link came before or after the final payment.
  it('counts a complaint for a chat-only link made before the final payment, and not for one made after it', async () => {
    const before = await figures();
    vi.setSystemTime(startPlus(0));
    const linkedBefore = await job('Fix a boiler', { attribute: false, writer: true, linkedAt: 8 });
    const linkedAfter = await job('Fix a cistern', { attribute: false, writer: true, linkedAt: 250 });
    vi.setSystemTime(startPlus(300));
    const linkTime = async (conversationId: string) =>
      (
        await withBusiness(t.db, seeded.first, (scope) =>
          scope.tx
            .select({ at: schema.events.occurredAt })
            .from(schema.events)
            .where(
              and(
                eq(schema.events.type, 'conversation.job_linked'),
                eq(schema.events.subjectId, conversationId),
              ),
            ),
        )
      )[0]?.at;
    // The link times as stored, against the payment at minute 180.
    expect(await linkTime(linkedBefore.conversationId)).toEqual(startPlus(8));
    expect(await linkTime(linkedAfter.conversationId)).toEqual(startPlus(250));
    for (const each of [linkedBefore, linkedAfter]) {
      await complaintOnChat(each.conversationId, startPlus(5));
      await invoiceAndPay(each.jobId, startPlus(180));
    }
    const after = await figures();
    expect(touchesOf(after.touched, 'Fix a boiler')).toEqual([
      [{ by: 'card', why: 'complaint', reason: 'complaint' }],
    ]);
    expect(titles(after.untouched.jobs)).toContain('Fix a cistern');
    expect(titles(after.touched)).not.toContain('Fix a cistern');
    expect(after.untouched.denominator - before.untouched.denominator).toBe(2);
  });

  // Nothing made after the closed week reaches into it: a chat first tied to the paid job once the week
  // is over has no evidence from the week, so an old card on it is no touch of that job.
  it('ignores a first link to the paid job made after the week', async () => {
    const before = await figures();
    vi.setSystemTime(new Date(week.end.getTime() + 60 * MINUTE));
    let paidJob: Awaited<ReturnType<typeof job>>;
    try {
      paidJob = await job('Fix a fence', { link: false });
      await withBusiness(t.db, seeded.first, (scope) =>
        linkConversationJob(scope, {
          conversationId: paidJob.conversationId,
          jobId: paidJob.jobId,
          by: TEST,
        }),
      );
    } finally {
      vi.setSystemTime(startPlus(300));
    }
    await complaintOnChat(paidJob.conversationId, startPlus(60));
    await invoiceAndPay(paidJob.jobId, startPlus(180));
    const after = await figures();
    expect(titles(after.untouched.jobs)).toContain('Fix a fence');
    expect(titles(after.touched)).not.toContain('Fix a fence');
    expect(after.untouched.denominator - before.untouched.denominator).toBe(1);
  });

  // An invoice paid upfront and reopened by added work is fully paid only at its last payment.
  it('counts a job at its final payment: touches between prepay and the balance count, and a reopened invoice owing is not counted', async () => {
    const before = await figures();
    const settled = await withBusiness(t.db, seeded.first, (scope) => newJob(scope, seeded.first));
    const owing = await withBusiness(t.db, seeded.first, (scope) => newJob(scope, seeded.first));
    const reopen = async (jobId: string) => {
      const invoice = await invoiceAndPay(jobId, week.start);
      const extended = await withBusiness(t.db, seeded.first, (scope) =>
        extendInvoice(scope, {
          jobId,
          lines: [...QUOTE, EXTRA],
          totalPence: 15_300,
          by: TEST,
          extraWorkId: randomUUID(),
        }),
      );
      expect(extended).toMatchObject({ extended: true });
      expect(extended?.outstandingPence).toBeGreaterThan(0);
      return { invoice, extended: extended! };
    };
    const one = await reopen(settled);
    await reopen(owing);
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseComplaint(scope, {
        jobId: settled,
        subjectId: randomUUID(),
        by: TEST,
        at: new Date(lastMinute.getTime() - MINUTE),
      }),
    );
    await withBusiness(t.db, seeded.first, (scope) =>
      pay(scope, one.invoice.invoiceId, one.extended.outstandingPence, lastMinute),
    );
    const after = await figures();
    expect(after.untouched.denominator - before.untouched.denominator).toBe(1);
    expect(after.untouched.numerator - before.untouched.numerator).toBe(0);
    expect(after.touched.filter((row) => row.jobId === settled).map((row) => row.touches)).toEqual([
      [{ by: 'card', why: 'complaint', reason: 'complaint' }],
    ]);
    expect([...after.touched, ...after.untouched.jobs].map((row) => row.jobId)).not.toContain(owing);
  });
});
