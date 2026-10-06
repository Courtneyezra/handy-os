/**
 * The balance at the end of a job: one invoice, VAT itemised, the reminder cadence queued, the
 * branded PDF, the provider's payment, and sign-off recording the job on the property with the
 * handyman's statement.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { queueSchema, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { liftOptOut, recordOptOut } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import {
  balanceExceptions,
  balanceInvoice,
  completeJob,
  createFakePaymentProvider,
  jobsRecordedOnProperty,
  runInvoiceReminder,
  settleBalancePayment,
  signOffJob,
  type BalanceNotice,
  type PaymentProvider,
} from './index';
import {
  BalanceNotRequestedError,
  JobHasNoPropertyError,
  JobNotCompletableError,
  JobNotDoneError,
  NoCompletionPhotoError,
  NotFoundError,
} from './errors';
import { issueInvoice } from './invoices';
import { setMoneySetting } from './settings';
import { addCompletionPhoto, BLINDS_LINES, newJob, pay, REPAIR_LINES, TEST } from './test-support';
import { appendEvent } from '@handy-os/db';
import { randomUUID } from 'node:crypto';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, (scope) =>
    setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', TEST),
  );
});
afterAll(() => t.close());

const first = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const DAY = 86_400_000;
const at = new Date('2026-10-12T10:00:00Z');
const handyman = () => seeded.first.parties.contractor;

const recording = () => {
  const notices: BalanceNotice[] = [];
  const deliver = async (notice: BalanceNotice) => {
    notices.push(notice);
  };
  return { notices, deliver };
};

const countingProvider = () => {
  const inner = createFakePaymentProvider();
  let requests = 0;
  const provider: PaymentProvider = {
    ...inner,
    requestPayment: async (request) => {
      requests += 1;
      return inner.requestPayment(request);
    },
  };
  return { provider, inner, requests: () => requests };
};

/** A job invoiced, its deposit paid, and a completion photo on file. */
async function readyJob(
  scope: BusinessScope,
  paymentOption: 'deposit_then_balance' | 'pay_in_full' = 'deposit_then_balance',
  lines = REPAIR_LINES,
) {
  const jobId = await newJob(scope, seeded.first);
  const invoice = await issueInvoice(scope, { jobId, lines, paymentOption, by: TEST });
  await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, at);
  await addCompletionPhoto(scope, jobId);
  return { jobId, invoice };
}

describe('presenting the balance', () => {
  it('invoices the outstanding amount, with the VAT inside it, and queues the cadence', async () => {
    const prepared = await first((scope) => readyJob(scope));
    expect(prepared.invoice).toMatchObject({
      dueOnAcceptancePence: 4100,
      balancePence: 6000,
      vatPence: 1683,
    });
    const { provider, requests } = countingProvider();
    const sent = recording();
    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider, deliver: sent.deliver, at },
    );

    expect(presented).toMatchObject({
      presented: true,
      balancePence: 6000,
      balanceVatPence: 1000,
      dueOn: '2026-10-26',
      provider: 'fake',
    });
    expect(presented.payUrl).toMatch(/^https:\/\/pay\.example\.invalid\//);
    expect(presented.pdf[0]).toBe(0x25);
    expect(requests()).toBe(1);
    // The seeded customer has a plain STOP, so the invoice goes on email only.
    expect(sent.notices.map((notice) => notice.channel)).toEqual(['email']);
    expect(sent.notices[0]?.body).toContain('£60.00');
    expect(sent.notices[0]?.body).toContain('£10.00');
    expect(sent.notices[0]?.idempotencyKey).toBe(`invoice.balance:${presented.invoiceId}:email`);

    const again = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider, deliver: sent.deliver, at },
    );
    expect(again.presented).toBe(false);
    expect(again.providerReference).toBe(presented.providerReference);
    expect(Buffer.from(again.pdf).equals(Buffer.from(presented.pdf))).toBe(true);
    expect(requests()).toBe(1);
    expect(sent.notices).toHaveLength(2);

    await first(async (scope) => {
      const view = await balanceInvoice(scope, presented.invoiceId);
      expect(view.balanceVatPence).toBe(1000);
      const docs = await scope.tx
        .select()
        .from(schema.documents)
        .where(
          and(eq(schema.documents.businessId, scope.businessId), eq(schema.documents.jobId, prepared.jobId)),
        );
      const pdfs = docs.filter((doc) => doc.kind === 'invoice_pdf');
      expect(pdfs).toHaveLength(1);
      expect(pdfs[0]).toMatchObject({
        durability: 'local_only',
        retentionClass: 'financial_record',
        storageKey: `invoice-pdf/${presented.invoiceId}.pdf`,
      });
      expect(pdfs[0]?.contentHash).toMatch(/^[0-9a-f]{64}$/);
      const queued = await scope.tx
        .select({ step: queueSchema.queueJobs.payload, runAt: queueSchema.queueJobs.runAt })
        .from(queueSchema.queueJobs)
        .where(eq(queueSchema.queueJobs.dedupeKey, `invoice.remind:${presented.invoiceId}:7`));
      const steps = await scope.tx
        .select({ payload: queueSchema.queueJobs.payload, runAt: queueSchema.queueJobs.runAt })
        .from(queueSchema.queueJobs)
        .where(eq(queueSchema.queueJobs.type, 'invoice.remind'));
      const ours = steps.filter(
        (row) =>
          row.payload !== null &&
          typeof row.payload === 'object' &&
          'invoiceId' in row.payload &&
          row.payload.invoiceId === presented.invoiceId,
      );
      expect(ours.map((row) => (row.payload as { step: number }).step).sort((a, b) => a - b)).toEqual([
        7, 14, 21, 30,
      ]);
      expect(ours.map((row) => row.runAt.getTime()).sort((a, b) => a - b)).toEqual(
        [7, 14, 21, 30].map((step) => at.getTime() + step * DAY),
      );
      expect(queued).toHaveLength(1);
      const [job] = await scope.tx
        .select({ stage: schema.jobs.stage })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, prepared.jobId)));
      expect(job?.stage).toBe('done');
    });
  });

  it('with no stop, sends the invoice on both channels the customer has', async () => {
    await first((scope) => liftOptOut(scope, { consentId: seeded.first.consentId, by: TEST }));
    const prepared = await first((scope) => readyJob(scope));
    const sent = recording();
    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider: createFakePaymentProvider(), deliver: sent.deliver, at },
    );
    expect(sent.notices.map((notice) => notice.channel)).toEqual(['email', 'whatsapp']);
    expect(presented.notices).toHaveLength(2);
    await first((scope) =>
      recordOptOut(scope, {
        identifierId: seeded.first.customerPhoneIdentifierId,
        partyId: seeded.first.parties.customer,
        scope: 'marketing',
        by: TEST,
      }),
    );
  });

  it('pays in full with no provider request and no reminders', async () => {
    const prepared = await first((scope) => readyJob(scope, 'pay_in_full'));
    expect(prepared.invoice.balancePence).toBe(0);
    const { provider, requests } = countingProvider();
    const sent = recording();
    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider, deliver: sent.deliver, at },
    );
    expect(presented).toMatchObject({
      balancePence: 0,
      provider: null,
      providerReference: null,
      payUrl: null,
    });
    expect(requests()).toBe(0);
    expect(sent.notices[0]?.body).toContain('is paid');
    await first(async (scope) => {
      const queued = await scope.tx
        .select({ payload: queueSchema.queueJobs.payload })
        .from(queueSchema.queueJobs)
        .where(eq(queueSchema.queueJobs.type, 'invoice.remind'));
      expect(
        queued.some(
          (row) =>
            row.payload !== null &&
            typeof row.payload === 'object' &&
            'invoiceId' in row.payload &&
            row.payload.invoiceId === presented.invoiceId,
        ),
      ).toBe(false);
      expect(
        await settleBalancePayment(scope, provider, { invoiceId: presented.invoiceId, by: TEST }),
      ).toEqual({
        outcome: 'nothing_due',
      });
    });
  });

  it('refuses a job that is not finished, has no photo, or has no property', async () => {
    const { provider } = countingProvider();
    const sent = recording();
    const finish = (jobId: string) =>
      completeJob(t.db, seeded.first, { jobId, by: TEST }, { provider, deliver: sent.deliver, at });

    const enquiry = await first(async (scope) => {
      const jobId = randomUUID();
      await scope.tx.insert(schema.jobs).values({
        id: jobId,
        businessId: scope.businessId,
        objectiveId: seeded.first.objectiveId,
        propertyId: seeded.first.propertyId,
        customerPartyId: seeded.first.parties.customer,
        stage: 'enquiry',
      });
      await appendEvent(scope, {
        type: 'job.created',
        actor: TEST,
        subjectId: jobId,
        payload: { objectiveId: seeded.first.objectiveId, stage: 'enquiry' },
        idempotencyKey: `test:job.created:${jobId}`,
        jobId,
      });
      return jobId;
    });
    await expect(finish(enquiry)).rejects.toBeInstanceOf(JobNotCompletableError);

    const bare = await first(async (scope) => {
      const jobId = await newJob(scope, seeded.first);
      await addCompletionPhoto(scope, jobId);
      return jobId;
    });
    await expect(finish(bare)).rejects.toBeInstanceOf(NotFoundError);

    const unpaidPhoto = await first(async (scope) => {
      const jobId = await newJob(scope, seeded.first);
      await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      return jobId;
    });
    await expect(finish(unpaidPhoto)).rejects.toBeInstanceOf(NoCompletionPhotoError);

    const homeless = await first(async (scope) => {
      const jobId = randomUUID();
      await scope.tx.insert(schema.jobs).values({
        id: jobId,
        businessId: scope.businessId,
        objectiveId: seeded.first.objectiveId,
        customerPartyId: seeded.first.parties.customer,
        stage: 'accepted',
      });
      await appendEvent(scope, {
        type: 'job.created',
        actor: TEST,
        subjectId: jobId,
        payload: { objectiveId: seeded.first.objectiveId, stage: 'accepted' },
        idempotencyKey: `test:job.created:${jobId}`,
        jobId,
      });
      await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      await addCompletionPhoto(scope, jobId);
      return jobId;
    });
    await expect(finish(homeless)).rejects.toBeInstanceOf(JobHasNoPropertyError);
  });
});

describe('paying the balance and reminding', () => {
  it('posts the balance when the provider has it, and not before', async () => {
    const prepared = await first((scope) => readyJob(scope));
    const { provider, inner } = countingProvider();
    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider, deliver: async () => {}, at },
    );
    const reference = presented.providerReference;
    if (!reference) throw new Error('the balance was not asked of the provider');

    expect(
      await first((scope) =>
        settleBalancePayment(scope, provider, { invoiceId: presented.invoiceId, by: TEST }),
      ),
    ).toEqual({ outcome: 'pending' });

    inner.failPayment(reference);
    expect(
      await first((scope) =>
        settleBalancePayment(scope, provider, { invoiceId: presented.invoiceId, by: TEST }),
      ),
    ).toEqual({ outcome: 'failed' });
  });

  it('records a succeeded balance once, with the VAT inside it', async () => {
    const prepared = await first((scope) => readyJob(scope));
    const { provider, inner } = countingProvider();
    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider, deliver: async () => {}, at },
    );
    if (!presented.providerReference) throw new Error('the balance was not asked of the provider');
    inner.settlePayment(presented.providerReference, new Date('2026-10-20T15:00:00Z'));
    const settled = await first((scope) =>
      settleBalancePayment(scope, provider, { invoiceId: presented.invoiceId, by: TEST }),
    );
    expect(settled).toMatchObject({
      outcome: 'recorded',
      payment: { recorded: true, vatPence: 1000, invoicePaid: true },
    });
    const replay = await first((scope) =>
      settleBalancePayment(scope, provider, { invoiceId: presented.invoiceId, by: TEST }),
    );
    expect(replay).toMatchObject({ outcome: 'recorded', payment: { recorded: false, invoicePaid: true } });
    const unpresented = await first((scope) => readyJob(scope));
    await expect(
      first((scope) =>
        settleBalancePayment(scope, provider, { invoiceId: unpresented.invoice.invoiceId, by: TEST }),
      ),
    ).rejects.toBeInstanceOf(BalanceNotRequestedError);
  });

  it('sends the three reminders, and on day 30 sends nothing and lists the invoice', async () => {
    const prepared = await first((scope) => readyJob(scope));
    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider: createFakePaymentProvider(), deliver: async () => {}, at },
    );
    const remind = (step: 7 | 14 | 21 | 30, now: Date) => {
      const sent = recording();
      return runInvoiceReminder(
        t.db,
        seeded.first,
        { invoiceId: presented.invoiceId, step, now },
        { deliver: sent.deliver },
      ).then((result) => ({ result, notices: sent.notices }));
    };
    expect(await remind(7, new Date(at.getTime() + 7 * DAY))).toMatchObject({
      result: { sent: 1, skipped: null },
    });
    expect((await remind(14, new Date(at.getTime() + 14 * DAY))).notices[0]?.body).toContain('Overdue');
    expect((await remind(21, new Date(at.getTime() + 21 * DAY))).notices[0]?.body).toContain('Final notice');
    expect(await remind(30, new Date(at.getTime() + 30 * DAY))).toEqual({
      result: { sent: 0, skipped: 'escalation' },
      notices: [],
    });
    await first(async (scope) => {
      const before = await balanceExceptions(scope, new Date(at.getTime() + 29 * DAY));
      expect(before.find((row) => row.invoiceId === presented.invoiceId)).toBeUndefined();
      const listed = await balanceExceptions(scope, new Date(at.getTime() + 30 * DAY));
      expect(listed.find((row) => row.invoiceId === presented.invoiceId)).toEqual(
        expect.objectContaining({
          invoiceId: presented.invoiceId,
          jobId: prepared.jobId,
          balancePence: 6000,
          reason: 'day_30',
          daysSincePresented: 30,
        }),
      );
    });
  });

  it('sends a do-not-contact the invoice once, and no reminder, and lists it from day 7', async () => {
    await first((scope) =>
      recordOptOut(scope, {
        identifierId: seeded.first.customerPhoneIdentifierId,
        partyId: seeded.first.parties.customer,
        scope: 'all',
        by: TEST,
      }),
    );
    const prepared = await first((scope) => readyJob(scope));
    const sent = recording();
    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider: createFakePaymentProvider(), deliver: sent.deliver, at },
    );
    expect(sent.notices.map((notice) => notice.channel)).toEqual(['email']);
    expect(sent.notices[0]?.sender).toBe('system.invoice');
    const reminder = recording();
    expect(
      await runInvoiceReminder(
        t.db,
        seeded.first,
        { invoiceId: presented.invoiceId, step: 7, now: new Date(at.getTime() + 7 * DAY) },
        { deliver: reminder.deliver },
      ),
    ).toEqual({ sent: 0, skipped: 'suppressed' });
    expect(reminder.notices).toEqual([]);
    await first(async (scope) => {
      expect(
        (await balanceExceptions(scope, new Date(at.getTime() + 6 * DAY))).find(
          (row) => row.invoiceId === presented.invoiceId,
        ),
      ).toBeUndefined();
      expect(
        (await balanceExceptions(scope, new Date(at.getTime() + 7 * DAY))).find(
          (row) => row.invoiceId === presented.invoiceId,
        ),
      ).toEqual(expect.objectContaining({ invoiceId: presented.invoiceId, reason: 'do_not_contact' }));
      await liftOptOut(scope, {
        consentId: (
          await recordOptOut(scope, {
            identifierId: seeded.first.customerPhoneIdentifierId,
            partyId: seeded.first.parties.customer,
            scope: 'all',
            by: TEST,
          })
        ).consentId,
        by: TEST,
      });
    });
  });
});

describe('sign-off', () => {
  const sign = (scope: BusinessScope, jobId: string, signedOffAt = new Date('2026-10-20T16:00:00Z')) =>
    signOffJob(scope, {
      jobId,
      contractorPartyId: handyman(),
      labourPence: 5000,
      materialsPence: 1200,
      signedOffAt,
      by: TEST,
    });

  it('pays the handyman after the balance is paid, and records the job on the property', async () => {
    const prepared = await first((scope) => readyJob(scope));
    await expect(first((scope) => sign(scope, prepared.jobId))).rejects.toBeInstanceOf(JobNotDoneError);

    const { provider, inner } = countingProvider();
    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider, deliver: async () => {}, at },
    );
    if (!presented.providerReference) throw new Error('the balance was not asked of the provider');
    const signedOffAt = new Date('2026-10-20T16:00:00Z');
    inner.settlePayment(presented.providerReference, signedOffAt);
    const signed = await first(async (scope) => {
      await settleBalancePayment(scope, provider, { invoiceId: presented.invoiceId, by: TEST });
      return sign(scope, prepared.jobId, signedOffAt);
    });
    expect(signed.closed).toBe(true);
    expect(signed.payout).toMatchObject({
      approved: true,
      cisInScope: true,
      cisDeductionPence: 1000,
      netPence: 5200,
    });
    expect(signed.statement).toContain('CIS deduction at 20% of labour');
    const again = await first((scope) => sign(scope, prepared.jobId, signedOffAt));
    expect(again.closed).toBe(false);
    expect(again.payout.approved).toBe(false);

    await first(async (scope) => {
      expect(await jobsRecordedOnProperty(scope, seeded.first.propertyId)).toEqual(
        expect.arrayContaining([expect.objectContaining({ jobId: prepared.jobId, closedAt: signedOffAt })]),
      );
    });
  });

  it('deducts nothing on a job outside the scheme', async () => {
    const prepared = await first((scope) => readyJob(scope, 'deposit_then_balance', BLINDS_LINES));
    const { provider, inner } = countingProvider();
    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider, deliver: async () => {}, at },
    );
    if (!presented.providerReference) throw new Error('the balance was not asked of the provider');
    inner.settlePayment(presented.providerReference, at);
    const signed = await first(async (scope) => {
      await settleBalancePayment(scope, provider, { invoiceId: presented.invoiceId, by: TEST });
      return sign(scope, prepared.jobId);
    });
    expect(signed.payout.cisInScope).toBe(false);
    expect(signed.statement).toContain('nothing is deducted');
  });
});
