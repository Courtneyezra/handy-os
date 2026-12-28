/**
 * Intent: HAO-1113's watch skill. Rule A11 (a quoted conversation closes after 30 days with no
 * acceptance, desk rulebook) and the held cards the skill clears once their work is over, each as a
 * recorded decision at approve with the skill's name and its reason. The adverse cases are the ones
 * that would hide work from Ben: a person on the job, a day short of 30, a card with a message to
 * answer, and a founder who set a tool to never.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  createCaseFile,
  demoteAction,
  takeThread,
  listOpenExceptions,
  loadCaseFile,
  raiseAddressMissing,
  raiseException,
  staleClosed,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { approveForPicks, draftAgentQuote, loadQuoteForJob } from '@handy-os/quoting';
import { watchStuckWork } from '@handy-os/orchestration';
import { eq } from 'drizzle-orm';

const DAY = 24 * 60 * 60_000;
const BY = systemActor('test');
const QUOTED_AT = new Date('2026-11-02T09:00:00Z');
const after = (days: number) => new Date(QUOTED_AT.getTime() + days * DAY);

let t: TestDatabase;
let business: SeededBusiness;
let fileId: string;

beforeEach(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  const { file } = openConversation(
    { personId: business.parties.customer, text: 'Can someone box in my bathroom pipes?' },
    { newId: () => randomUUID() },
  );
  file.stage = 'ready';
  file.openedAt = QUOTED_AT.toISOString();
  fileId = file.id;
  await withBusiness(t.db, business, (scope) =>
    createCaseFile(scope, {
      file,
      conversationId: business.conversationId,
      partyId: business.parties.customer,
      jobId: business.jobId,
      by: BY,
    }),
  );
  await moveJob('quoted', QUOTED_AT);
  await recordQuoteSent(QUOTED_AT);
  // The seeded job has a paid deposit: a quote nobody took up has no checkout.
  await closeCheckouts();
});
afterEach(() => t.close());

async function closeCheckouts() {
  await withBusiness(t.db, business, async (scope) => {
    for (const checkout of await scope.tx
      .select({ id: schema.checkouts.id })
      .from(schema.checkouts)
      .where(eq(schema.checkouts.jobId, business.jobId))) {
      await scope.tx
        .update(schema.checkouts)
        .set({ status: 'expired', closedAt: QUOTED_AT, paidAt: null, paymentId: null, invoiceId: null })
        .where(eq(schema.checkouts.id, checkout.id));
      await appendEvent(scope, {
        type: 'checkout.closed',
        actor: BY,
        subjectId: checkout.id,
        payload: { status: 'expired' },
        idempotencyKey: `test:watch:checkout:${checkout.id}`,
        jobId: business.jobId,
      });
    }
  });
}

/**
 * The customer is sent a quote at `at`: the job's current version, or a freshly priced one when
 * `revised`, approved, with the record the outbound gate keeps of its link reaching them, which is what
 * `quoteFirstSentAt` reads.
 */
async function recordQuoteSent(at: Date, { revised = false }: { revised?: boolean } = {}) {
  if (revised)
    await draftAgentQuote(
      t.db,
      business,
      {
        jobId: business.jobId,
        pricedForPartyId: business.parties.contractor,
        lines: [
          {
            lineKey: 'line-1',
            description: 'Box in the exposed pipes and paint them',
            category: 'plumbing_minor' as const,
            minutes: 90,
            materials: [],
            confidence: 0.9,
            assumptions: [],
          },
        ],
        openQuestions: [],
        explanation: 'We will box in and paint your pipes.',
        flexDays: {},
        attemptKey: `test:watch:${business.jobId}:revised`,
      },
      at,
    );
  await withBusiness(t.db, business, async (scope) => {
    const quote = (await loadQuoteForJob(scope, business.jobId))!;
    const version = { id: quote.current!.id };
    if (!(await approveForPicks(scope, version.id, at))) throw new Error('the quote was not approved');
    const turnId = randomUUID();
    await scope.tx.insert(schema.turns).values({
      id: turnId,
      businessId: scope.businessId,
      conversationId: business.conversationId,
      direction: 'outbound',
      channel: 'whatsapp',
      status: 'sent',
      body: 'Your quote is ready.',
      approver: BY,
      retentionClass: 'conversation',
      jobId: business.jobId,
      occurredAt: at,
    });
    await appendEvent(scope, {
      type: 'turn.recorded',
      actor: BY,
      subjectId: turnId,
      payload: {
        conversationId: business.conversationId,
        direction: 'outbound',
        channel: 'whatsapp',
        quoteVersionId: version.id,
        jobId: business.jobId,
      },
      idempotencyKey: `turn.recorded:send:quote.link:${version.id}`,
      partyId: business.parties.customer,
      jobId: business.jobId,
      occurredAt: at,
    });
  });
}

async function moveJob(to: 'quoted' | 'cancelled', at: Date) {
  const [job] = await t.admin<{ stage: string }>(`select stage from jobs where id = $1`, [business.jobId]);
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx.update(schema.jobs).set({ stage: to }).where(eq(schema.jobs.id, business.jobId));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: BY,
      subjectId: business.jobId,
      jobId: business.jobId,
      payload: { from: job!.stage as never, to },
      idempotencyKey: `test:watch:${to}:${business.jobId}`,
      occurredAt: at,
    });
  });
}

const run = (now: Date) => watchStuckWork(t.db, business, { now });
const decisions = () =>
  t.admin<{ payload: { skill: string; tool: string; autonomy: string; action: string } }>(
    `select payload from events where business_id = $1 and type = 'agent.decided' and payload->>'skill' = 'watch' order by seq`,
    [business.businessId],
  );
const raise = (reason: string, key: string) =>
  withBusiness(t.db, business, (scope) =>
    raiseException(scope, { jobId: business.jobId, kind: 'held', reason, context: {}, key, by: BY }),
  );
const openReasons = () =>
  withBusiness(t.db, business, async (scope) => (await listOpenExceptions(scope)).map((card) => card.reason));

describe('rule A11: a quoted conversation nobody takes up', () => {
  it('stays open at 29 days and closes at 31, as a stale quote, with a decision for Ben to review', async () => {
    expect(await run(after(29))).toEqual({ closed: 0, cleared: 0, failed: 0, complete: true });
    expect((await withBusiness(t.db, business, (scope) => loadCaseFile(scope, fileId)))!.file.stage).toBe(
      'ready',
    );

    expect(await run(after(31))).toEqual({ closed: 1, cleared: 0, failed: 0, complete: true });
    const stored = (await withBusiness(t.db, business, (scope) => loadCaseFile(scope, fileId)))!;
    expect(staleClosed(stored.file)).toBe(true);
    expect(await decisions()).toEqual([
      {
        payload: expect.objectContaining({
          skill: 'watch',
          tool: 'close_quiet_chat',
          action: 'close_quiet_chat',
          autonomy: 'approve',
          arguments: expect.objectContaining({ category: 'plumbing_minor' }),
        }),
      },
    ]);
    const [closer] = await t.admin<{ actor: string }>(
      `select actor from events where subject_id = $1 and type = 'casefile.recorded' order by seq desc limit 1`,
      [fileId],
    );
    expect(closer!.actor).toBe('agent:lead');
    // Closed once: another pass has nothing to close.
    expect(await run(after(40))).toEqual({ closed: 0, cleared: 0, failed: 0, complete: true });
  });

  it('leaves a conversation alone while a person is on its job', async () => {
    await raise('late_no_day', 'held:late_no_day:test');
    expect(await run(after(31))).toEqual({ closed: 0, cleared: 0, failed: 0, complete: true });
    expect(await openReasons()).toEqual(['late_no_day']);
  });

  it('leaves a conversation alone while the customer has a payment open', async () => {
    await withBusiness(t.db, business, async (scope) => {
      const [checkout] = await scope.tx
        .select()
        .from(schema.checkouts)
        .where(eq(schema.checkouts.jobId, business.jobId));
      const id = randomUUID();
      await scope.tx.insert(schema.checkouts).values({
        ...checkout!,
        id,
        status: 'open',
        paidAt: null,
        closedAt: null,
        paymentId: null,
        invoiceId: null,
        providerReference: `open-${id}`,
      });
      await appendEvent(scope, {
        type: 'checkout.opened',
        actor: BY,
        subjectId: id,
        payload: {
          quoteVersionId: checkout!.quoteVersionId,
          bookingId: checkout!.bookingId,
          paymentOption: checkout!.paymentOption,
          amountPence: 4100,
        },
        idempotencyKey: `test:watch:open-checkout:${id}`,
        jobId: business.jobId,
      });
    });
    expect(await run(after(31))).toEqual({ closed: 0, cleared: 0, failed: 0, complete: true });
  });

  it('counts 30 days from the quote that last reached the customer, not from the job’s first quote', async () => {
    await recordQuoteSent(after(20), { revised: true });
    expect(await run(after(31))).toEqual({ closed: 0, cleared: 0, failed: 0, complete: true });
    expect(await run(after(51))).toEqual({ closed: 1, cleared: 0, failed: 0, complete: true });
  });

  it('leaves a conversation alone while a person holds its thread', async () => {
    await withBusiness(t.db, business, (scope) =>
      takeThread(scope, {
        conversationId: business.conversationId,
        by: `party:${business.parties.operator}`,
        jobId: business.jobId,
        at: after(5),
        idempotencyKey: 'test:watch:take',
      }),
    );
    expect(await run(after(31))).toEqual({ closed: 0, cleared: 0, failed: 0, complete: true });
    expect(await decisions()).toEqual([]);
  });

  it('leaves a conversation alone while a card about the chat alone waits for a person', async () => {
    await withBusiness(t.db, business, (scope) =>
      raiseException(scope, {
        conversationId: business.conversationId,
        kind: 'held',
        reason: 'late_no_day',
        context: {},
        key: 'held:chat-only:test',
        by: BY,
      }),
    );
    expect(await run(after(31))).toEqual({ closed: 0, cleared: 0, failed: 0, complete: true });
    expect(await decisions()).toEqual([]);
  });

  it('says its pass is incomplete when it was told to stop', async () => {
    expect(await watchStuckWork(t.db, business, { now: after(31), draining: () => true })).toMatchObject({
      closed: 0,
      complete: false,
    });
    expect(await decisions()).toEqual([]);
  });

  it('stands down when the founder has set the tool to never', async () => {
    await withBusiness(t.db, business, async (scope) => {
      await demoteAction(scope, { action: 'close_quiet_chat', segment: null, by: BY, at: after(1) });
    });
    expect(await run(after(31))).toEqual({ closed: 0, cleared: 0, failed: 0, complete: true });
    expect(await decisions()).toEqual([]);
  });
});

describe('clearing a held card whose work is over', () => {
  it('records the category the ladder reads on its decision, and clears every card across pages', async () => {
    await withBusiness(t.db, business, async (scope) => {
      await raiseAddressMissing(scope, { jobId: business.jobId, by: BY, at: after(1) });
      await raiseException(scope, {
        jobId: business.jobId,
        kind: 'held',
        reason: 'no_bookable_dates',
        context: {},
        key: 'held:no_bookable_dates:test',
        by: BY,
        at: after(1),
      });
    });
    await moveJob('cancelled', after(2));
    expect(await watchStuckWork(t.db, business, { now: after(3), pageSize: 1 })).toEqual({
      closed: 0,
      cleared: 2,
      failed: 0,
      complete: true,
    });
    expect(await openReasons()).toEqual([]);
    const rows = await t.admin<{ category: string | null }>(
      `select payload->'arguments'->>'category' as category from events where business_id = $1 and type = 'agent.decided' and payload->>'skill' = 'watch'`,
      [business.businessId],
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.category).toBe('plumbing_minor');
  });

  it('clears a watch card once its job has ended, and records why', async () => {
    await withBusiness(t.db, business, (scope) =>
      raiseAddressMissing(scope, { jobId: business.jobId, by: BY, at: after(1) }),
    );
    await moveJob('cancelled', after(2));
    expect(await run(after(3))).toEqual({ closed: 0, cleared: 1, failed: 0, complete: true });
    expect(await openReasons()).toEqual([]);
    expect((await decisions()).map((row) => row.payload.tool)).toEqual(['clear_moot_hold']);
    const [by] = await t.admin<{ actor: string }>(
      `select actor from events where business_id = $1 and type = 'exception.resolved' order by seq desc limit 1`,
      [business.businessId],
    );
    expect(by!.actor).toBe('agent:lead');
  });

  it('leaves a held card that asks a person something, even on an ended job', async () => {
    await raise('late_no_day', 'held:late_no_day:test');
    await moveJob('cancelled', after(2));
    expect(await run(after(3))).toEqual({ closed: 0, cleared: 0, failed: 0, complete: true });
    expect(await openReasons()).toEqual(['late_no_day']);
  });

  it('keeps a watch card while its job is live, even after its conversation closed stale', async () => {
    await raise('no_bookable_dates', 'held:no_bookable_dates:test');
    expect(await run(after(31))).toEqual({ closed: 1, cleared: 0, failed: 0, complete: true });
    expect(await openReasons()).toEqual(['no_bookable_dates']);
  });

  it('stands down when the founder has set the clearing tool to never', async () => {
    await raise('address_missing', 'held:address_missing:test');
    await moveJob('cancelled', after(2));
    await withBusiness(t.db, business, (scope) =>
      demoteAction(scope, { action: 'clear_moot_hold', segment: null, by: BY, at: after(1) }),
    );
    expect(await run(after(3))).toEqual({ closed: 0, cleared: 0, failed: 0, complete: true });
    expect(await openReasons()).toEqual(['address_missing']);
    expect(await decisions()).toEqual([]);
  });
});
