/**
 * The balance at the end of a job: one invoice, VAT itemised, the reminder cadence queued, the
 * branded PDF, the provider's payment, and sign-off recording the job on the property with the
 * handyman's statement.
 */
import net from 'node:net';
import { inflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { queueSchema, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  addIdentifier,
  createParty,
  liftOptOut,
  recordOptOut,
  recordReminderRefusal,
  optOutsOfParty,
  setPayerName,
} from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import { receiveMessage, sendMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { API_ROUTES } from '@handy-os/contracts';
import {
  requestOpeningBalances,
  balanceExceptions,
  balanceInvoice,
  completeJob,
  createFakeDocumentStore,
  createFakePaymentProvider,
  jobsRecordedOnProperty,
  loadInvoicePdf,
  noteBalanceUndelivered,
  renderBalanceInvoicePdf,
  runInvoiceReminder,
  settleBalancePayment,
  signOffJob,
  type BalanceInvoiceView,
  type BalanceNotice,
  type PaymentProvider,
} from './index';
import {
  BalanceNotRequestedError,
  JobHasNoPropertyError,
  JobNotCompletableError,
  JobNotDoneError,
  MoneyRuleError,
  NoCompletionPhotoError,
  NotFoundError,
} from './errors';
import { addLateDateChangeFee, extendInvoice, issueInvoice, moveEveningOnInvoice } from './invoices';
import { pricedLinesOfQuote, type QuotedLine } from './quote-lines';
import { sendBalanceNotices } from './balance-notice';
import { listOpenExceptions } from '@handy-os/desk';
import { setMoneySetting } from './settings';
import {
  addValidatedCompletion,
  addCompletionPhoto,
  BLINDS_LINES,
  newJob,
  pay,
  REPAIR_LINES,
  TEST,
} from './test-support';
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
const settle = async (
  scope: BusinessScope,
  provider: PaymentProvider,
  invoiceId: string,
  reference: string | null,
) =>
  settleBalancePayment(scope, {
    invoiceId,
    by: TEST,
    provider: provider.name,
    payment: reference ? await provider.getPayment(reference) : null,
  });
const DAY = 86_400_000;
const at = new Date('2026-10-12T10:00:00Z');
const handyman = () => seeded.first.parties.contractor;
const documents = createFakeDocumentStore();
const pdf = { documents, publicBaseUrl: 'https://api.example.invalid/' };

const recording = () => {
  const notices: BalanceNotice[] = [];
  const deliver = async (sent: BalanceNotice[]) => {
    notices.push(...sent);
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
  customerPartyId = seeded.first.parties.customer,
) {
  const jobId = await newJob(scope, {
    ...seeded.first,
    parties: { ...seeded.first.parties, customer: customerPartyId },
  });
  const invoice = await issueInvoice(scope, { jobId, lines, paymentOption, by: TEST });
  await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, at);
  await addCompletionPhoto(scope, jobId);
  await addValidatedCompletion(scope, jobId);
  return { jobId, invoice };
}

describe('presenting the balance', () => {
  it('asks again for a changed balance when it moved while the provider was being asked', async () => {
    const prepared = await first((scope) => readyJob(scope));
    const inner = createFakePaymentProvider();
    const amounts = new Map<string, number>();
    const asked: number[] = [];
    let moveBalance = true;
    const provider: PaymentProvider = {
      ...inner,
      requestPayment: async (request) => {
        const before = amounts.get(request.idempotencyKey);
        if (before !== undefined && before !== request.amountPence)
          throw new Error('idempotency key reused with different parameters');
        amounts.set(request.idempotencyKey, request.amountPence);
        asked.push(request.amountPence);
        if (moveBalance) {
          moveBalance = false;
          await first((scope) => pay(scope, prepared.invoice.invoiceId, 1000, at));
        }
        return inner.requestPayment(request);
      },
    };
    const complete = () =>
      completeJob(
        t.db,
        seeded.first,
        { jobId: prepared.jobId, by: TEST },
        { provider, pdf, deliver: recording().deliver, at },
      );
    await expect(complete()).rejects.toBeInstanceOf(MoneyRuleError);
    const presented = await complete();
    expect(asked).toEqual([6000, 5000]);
    expect(presented).toMatchObject({ presented: true, balancePence: 5000 });
    expect((await complete()).providerReference).toBe(presented.providerReference);
    expect(asked).toEqual([6000, 5000]);
  });

  // HAO-1774 part effect-keys: the balance link is keyed as the invoice's payable before it is put up,
  // so an answer lost on the way back is the same link when the balance is presented again.
  it('presents the same link after the provider’s answer was lost, keyed before it was put up', async () => {
    const prepared = await first((scope) => readyJob(scope));
    const inner = createFakePaymentProvider();
    let lost: string | null = null;
    const provider: PaymentProvider = {
      ...inner,
      requestPayment: async (request) => {
        const made = await inner.requestPayment(request);
        if (lost) return made;
        lost = made.reference;
        throw new Error('the answer was lost on the way back');
      },
    };
    const complete = () =>
      completeJob(
        t.db,
        seeded.first,
        { jobId: prepared.jobId, by: TEST },
        { provider, pdf, deliver: recording().deliver, at },
      );
    await expect(complete()).rejects.toThrow('the answer was lost on the way back');
    const effect = () =>
      t.admin<{
        state: string;
        subject_ref: string;
        amount_pence: number;
        provider_reference: string | null;
      }>(
        'select state, subject_ref, amount_pence, provider_reference from effect_intents where business_id = $1 and effect_key = $2',
        [seeded.first.businessId, `charge:payable:balance:${prepared.invoice.invoiceId}:6000`],
      );
    expect(await effect()).toEqual([
      {
        state: 'submitted_unknown',
        subject_ref: `invoice:${prepared.invoice.invoiceId}`,
        amount_pence: 6000,
        provider_reference: null,
      },
    ]);

    const presented = await complete();
    expect(presented).toMatchObject({ presented: true, balancePence: 6000, providerReference: lost });
    expect(await effect()).toMatchObject([{ state: 'submitted_unknown' }]);
  });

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
      { provider, pdf, deliver: sent.deliver, at },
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
    const words = pdfWords(presented.pdf);
    expect(words).toContain(
      'If the work is not right, we will put it right at no charge within 12 months of the job.',
    );
    expect(words).toContain('Your legal rights still apply.');
    expect(requests()).toBe(1);
    // The seeded customer has a plain STOP, so the invoice goes on email only.
    expect(sent.notices.map((notice) => notice.channel)).toEqual(['email']);
    expect(sent.notices[0]?.body).toContain('£60.00');
    expect(sent.notices[0]?.body).toContain('£10.00');
    expect(sent.notices[0]?.idempotencyKey).toBe(`invoice.balance:${presented.invoiceId}:email`);
    expect(presented.invoiceUrl).toMatch(
      /^https:\/\/api\.example\.invalid\/public\/v1\/invoices\/[\w-]{44}\.pdf$/,
    );
    expect(sent.notices[0]?.body).toContain(`Your invoice: ${presented.invoiceUrl}`);
    expect(sent.notices[0]?.fields).toEqual({
      number: expect.stringMatching(/^INV-/),
      balance: '£60.00',
      due_on: expect.any(String),
      pay_url: presented.payUrl,
    });

    const again = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider, pdf, deliver: sent.deliver, at },
    );
    expect(again.presented).toBe(false);
    expect(again.invoiceUrl).toBe(presented.invoiceUrl);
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
      });
      expect(pdfs[0]?.contentHash).toMatch(/^[0-9a-f]{64}$/);
      const kept = documents.kept.get(pdfs[0]!.storageKey);
      expect(kept?.contentType).toBe('application/pdf');
      expect(Buffer.from(kept!.bytes).equals(Buffer.from(presented.pdf))).toBe(true);
      const token = presented.invoiceUrl.match(/invoices\/([\w-]+)\.pdf$/)![1]!;
      expect(pdfs[0]?.storageKey).toBe(`invoice-pdf/${token}.pdf`);
      expect(await loadInvoicePdf(scope, documents, token)).toEqual(kept!.bytes);
      expect(await loadInvoicePdf(scope, documents, token.slice(0, 22) + 'A'.repeat(22))).toBeNull();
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

  // Intent (the approved payer-name plan): the invoice is made out to the payer named on the quote,
  // and once presented it keeps that name.
  it('makes the invoice out to the payer named on the quote, and keeps the name after', async () => {
    const prepared = await first((scope) => readyJob(scope));
    const name = (to: string | null) =>
      first((scope) =>
        setPayerName(scope, { jobId: prepared.jobId, name: to, createdFrom: 'staff', by: TEST }),
      );
    expect(await name('Orla Penhallow')).toEqual({ ok: true, changed: true });

    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider: createFakePaymentProvider(), pdf, deliver: recording().deliver, at },
    );
    expect(pdfWords(presented.pdf)).toContain('Orla Penhallow');

    expect(await name('Rowan Penhallow')).toEqual({ ok: false, reason: 'invoiced' });
    expect(await name(null)).toEqual({ ok: false, reason: 'invoiced' });
    await first(async (scope) => {
      const [invoice] = await scope.tx
        .select({ customer: schema.invoices.customerPartyId })
        .from(schema.invoices)
        .where(eq(schema.invoices.id, presented.invoiceId));
      expect(invoice?.customer).toBe(seeded.first.parties.customer);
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
      { provider: createFakePaymentProvider(), pdf, deliver: sent.deliver, at },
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
      { provider, pdf, deliver: sent.deliver, at },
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
      expect(await settle(scope, provider, presented.invoiceId, presented.providerReference)).toEqual({
        outcome: 'nothing_due',
      });
    });
  });

  it('refuses a job that is not finished, has no photo, or has no property', async () => {
    const { provider } = countingProvider();
    const sent = recording();
    const finish = (jobId: string) =>
      completeJob(t.db, seeded.first, { jobId, by: TEST }, { provider, pdf, deliver: sent.deliver, at });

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
      await addValidatedCompletion(scope, jobId);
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
        propertyId: seeded.first.propertyId,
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
      await scope.tx
        .update(schema.jobs)
        .set({ propertyId: null })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: TEST,
        subjectId: jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `test:lost-property:${jobId}`,
        jobId,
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
      { provider, pdf, deliver: async () => {}, at },
    );
    const reference = presented.providerReference;
    if (!reference) throw new Error('the balance was not asked of the provider');

    expect(
      await first((scope) => settle(scope, provider, presented.invoiceId, presented.providerReference)),
    ).toEqual({ outcome: 'pending' });

    inner.failPayment(reference);
    expect(
      await first((scope) => settle(scope, provider, presented.invoiceId, presented.providerReference)),
    ).toEqual({ outcome: 'failed' });
  });

  it('records a succeeded balance once, with the VAT inside it', async () => {
    const prepared = await first((scope) => readyJob(scope));
    const { provider, inner } = countingProvider();
    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider, pdf, deliver: async () => {}, at },
    );
    if (!presented.providerReference) throw new Error('the balance was not asked of the provider');
    inner.settlePayment(presented.providerReference, new Date('2026-10-20T15:00:00Z'));
    const settled = await first((scope) =>
      settle(scope, provider, presented.invoiceId, presented.providerReference),
    );
    expect(settled).toMatchObject({
      outcome: 'recorded',
      payment: { recorded: true, vatPence: 1000, invoicePaid: true },
    });
    const replay = await first((scope) =>
      settle(scope, provider, presented.invoiceId, presented.providerReference),
    );
    expect(replay).toMatchObject({ outcome: 'recorded', payment: { recorded: false, invoicePaid: true } });
    const unpresented = await first((scope) => readyJob(scope));
    await expect(
      first((scope) => settle(scope, provider, unpresented.invoice.invoiceId, null)),
    ).rejects.toBeInstanceOf(BalanceNotRequestedError);
  });

  it('sends the three reminders, and on day 30 sends nothing and lists the invoice', async () => {
    const prepared = await first((scope) => readyJob(scope));
    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider: createFakePaymentProvider(), pdf, deliver: async () => {}, at },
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
    const dueToday = await remind(14, new Date(at.getTime() + 14 * DAY));
    expect(dueToday.notices[0]?.body).toContain('Due today');
    expect(dueToday.notices[0]?.body).not.toContain('Overdue');
    expect((await remind(21, new Date(at.getTime() + 21 * DAY))).notices[0]?.body).toMatch(
      /^Overdue\. Final notice\./,
    );
    // The words follow the date it goes on, not the step: a day-14 reminder run a day late is overdue,
    // and one run a day early is not yet due.
    expect((await remind(14, new Date(at.getTime() + 15 * DAY))).notices[0]?.body).toMatch(/^Overdue\. /);
    expect((await remind(14, new Date(at.getTime() + 13 * DAY))).notices[0]?.body).toMatch(
      /^Friendly reminder\. /,
    );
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
      { provider: createFakePaymentProvider(), pdf, deliver: sent.deliver, at },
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
      { provider, pdf, deliver: async () => {}, at },
    );
    if (!presented.providerReference) throw new Error('the balance was not asked of the provider');
    const signedOffAt = new Date('2026-10-20T16:00:00Z');
    inner.settlePayment(presented.providerReference, signedOffAt);
    const signed = await first(async (scope) => {
      await settle(scope, provider, presented.invoiceId, presented.providerReference);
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
      { provider, pdf, deliver: async () => {}, at },
    );
    if (!presented.providerReference) throw new Error('the balance was not asked of the provider');
    inner.settlePayment(presented.providerReference, at);
    const signed = await first(async (scope) => {
      await settle(scope, provider, presented.invoiceId, presented.providerReference);
      return sign(scope, prepared.jobId);
    });
    expect(signed.payout.cisInScope).toBe(false);
    expect(signed.statement).toContain('nothing is deducted');
  });

  it('lists an invoice at once when neither phone channel delivered it', async () => {
    const prepared = await first((scope) => readyJob(scope));
    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider: createFakePaymentProvider(), pdf, deliver: async () => {}, at },
    );
    await first((scope) => noteBalanceUndelivered(scope, { invoiceId: presented.invoiceId, by: TEST, at }));
    await first(async (scope) => {
      const listed = await balanceExceptions(scope, at);
      expect(listed.find((row) => row.invoiceId === presented.invoiceId)).toEqual(
        expect.objectContaining({
          invoiceId: presented.invoiceId,
          jobId: prepared.jobId,
          balancePence: 6000,
          reason: 'undelivered',
          daysSincePresented: 0,
        }),
      );
      expect(await noteBalanceUndelivered(scope, { invoiceId: presented.invoiceId, by: TEST, at })).toEqual({
        noted: false,
      });
    });
  });
});

const sampleParty = {
  tradingName: 'Handy Services',
  vatNumber: 'GB000000009',
  phone: '+441632960000',
  email: 'accounts@handy.example.invalid',
  customerName: 'Łukasz 🔧',
  addressLines: ['1 Test Street', 'Nottingham', 'NG1 1AA'],
};

function sampleView(count: number): BalanceInvoiceView {
  const lines = Array.from({ length: count }, () => ({
    category: 'general_repairs' as const,
    kind: 'labour' as const,
    grossPence: 1200,
    netPence: 1000,
    vatPence: 200,
    vatRate: 'standard' as const,
    vatRateBps: 2000,
  }));
  return {
    invoiceId: '00000000-0000-4000-8000-000000000001',
    jobId: '00000000-0000-4000-8000-000000000002',
    customerPartyId: '00000000-0000-4000-8000-000000000003',
    number: 1,
    status: 'open',
    lines,
    byRate: [],
    totalGrossPence: 1200 * count,
    totalNetPence: 1000 * count,
    totalVatPence: 200 * count,
    paidPence: 0,
    dueOnAcceptancePence: 0,
    balancePence: 1200 * count,
    balanceVatPence: 200 * count,
    cisInScope: true,
    presentedAt: new Date('2026-10-06T12:00:00Z'),
    dueOn: '2026-10-20',
    payUrl: 'https://pay.example.invalid/balance',
  };
}

/** A PDF hex or literal string, as the bytes the page content drew. */
const pdfString = (token: string): string => {
  if (token.startsWith('<')) {
    const hex = token.slice(1, -1).replace(/\s/g, '');
    const bytes = hex.match(/[0-9A-Fa-f]{2}/g) ?? [];
    return Buffer.from(bytes.map((byte) => Number.parseInt(byte, 16))).toString('latin1');
  }
  return token.slice(1, -1).replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_match, code: string) => {
    if (code === 'n') return '\n';
    if (code === 'r') return '\r';
    if (code === 't') return '\t';
    if (code === 'b') return '\b';
    if (code === 'f') return '\f';
    if (/^[0-7]+$/.test(code)) return String.fromCharCode(Number.parseInt(code, 8));
    return code;
  });
};

/** The words drawn on the invoice, including those Flate-compressed in the page streams. */
const pdfWords = (pdf: Uint8Array): string => {
  const raw = Buffer.from(pdf).toString('latin1');
  const contents: string[] = [];
  for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    const stream = match[1];
    if (!stream) continue;
    try {
      contents.push(inflateSync(Buffer.from(stream, 'latin1')).toString('latin1'));
    } catch {
      contents.push(stream);
    }
  }
  const drawn: string[] = [];
  for (const content of contents) {
    for (const token of content.matchAll(/<[0-9A-Fa-f\s]+>|\((?:\\.|[^\\)])*\)/g)) {
      const word = token[0];
      if (word) drawn.push(pdfString(word));
    }
  }
  return drawn.join('\n');
};

describe('the invoice PDF', () => {
  const input = {
    view: sampleView(2),
    party: sampleParty,
    issuedOn: '2026-10-06',
    producedAt: new Date('2026-10-06T12:00:00Z'),
  };

  it('draws a name the font cannot encode, and prints no claim the business has not set', async () => {
    const pdf = await renderBalanceInvoicePdf(input);
    expect(pdf[0]).toBe(0x25);
    const text = pdfWords(pdf);
    expect(text).toContain('?ukasz ?');
    expect(text).not.toContain('Public Liability');
    expect(text).not.toContain('DBS Checked');
    expect(text).not.toContain('Next-day slots');
    const again = await renderBalanceInvoicePdf(input);
    expect(Buffer.from(again).equals(Buffer.from(pdf))).toBe(true);
  });

  it('names the legal entity in the footer once the business has recorded one', async () => {
    expect(pdfWords(await renderBalanceInvoicePdf(input))).not.toContain('trading name of');
    const named = pdfWords(
      await renderBalanceInvoicePdf({
        ...input,
        party: { ...sampleParty, legalEntity: 'Invented Trading Ltd' },
      }),
    );
    expect(named).toContain('Handy Services is the trading name of Invented Trading Ltd');
    // A sole trader whose registered name is the trading name is not named twice.
    const same = pdfWords(
      await renderBalanceInvoicePdf({ ...input, party: { ...sampleParty, legalEntity: 'Handy Services' } }),
    );
    expect(same).not.toContain('trading name of');
  });

  it('prints a claim only when the business has set it, and continues onto another page', async () => {
    const claimed = await renderBalanceInvoicePdf({
      ...input,
      claims: { badges: ['DBS Checked'], footer: ['Next-day slots'] },
    });
    const claimedText = pdfWords(claimed);
    expect(claimedText).toContain('DBS Checked');
    expect(claimedText).toContain('Next-day slots');
    const long = await renderBalanceInvoicePdf({ ...input, view: sampleView(40) });
    expect((await PDFDocument.load(long)).getPageCount()).toBeGreaterThan(1);
  });
});

/**
 * The £204 quote from the checkout: a tap and shelves. Deposit £69. An accepted £60 of extra labour
 * brings the job to £264, so the balance charged is £195.
 */
const QUOTE_204: QuotedLine[] = [
  {
    category: 'plumbing_minor',
    labourPence: 9_000,
    materialsPence: 1_100,
    adjustmentPence: -800,
    vatRateBps: 2000,
  },
  {
    category: 'shelving',
    labourPence: 12_000,
    materialsPence: 0,
    adjustmentPence: -900,
    vatRateBps: 2000,
  },
];
const EXTRA_60: QuotedLine = {
  category: 'general_fixing',
  labourPence: 6_000,
  materialsPence: 0,
  adjustmentPence: 0,
  vatRateBps: 2000,
};
const ACCEPTED = [...QUOTE_204, EXTRA_60];

const asking = () => {
  const inner = createFakePaymentProvider();
  const amounts: number[] = [];
  const provider: PaymentProvider = {
    ...inner,
    requestPayment: async (request) => {
      amounts.push(request.amountPence);
      return inner.requestPayment(request);
    },
  };
  return { provider, inner, amounts };
};

describe('accepted extra work on the invoice', () => {
  const extend = (
    scope: BusinessScope,
    jobId: string,
    extraWorkId: string,
    lines: readonly QuotedLine[] = ACCEPTED,
    totalPence = 26_400,
  ) =>
    extendInvoice(scope, {
      jobId,
      lines,
      totalPence,
      by: TEST,
      extraWorkId,
    });

  it('keeps a late date-change fee through extra work and collects it through the existing balance path', async () => {
    const prepared = await first((scope) =>
      readyJob(scope, 'deposit_then_balance', pricedLinesOfQuote(QUOTE_204)),
    );
    const changeId = randomUUID();
    await first((scope) => addLateDateChangeFee(scope, { jobId: prepared.jobId, changeId, by: TEST }, at));
    await first((scope) => addLateDateChangeFee(scope, { jobId: prepared.jobId, changeId, by: TEST }, at));
    const updated = await first((scope) => extend(scope, prepared.jobId, randomUUID()));
    expect(updated).toMatchObject({ totalGrossPence: 27_900, outstandingPence: 21_000 });
    const { provider, amounts } = asking();
    await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider, pdf, deliver: recording().deliver, at },
    );
    expect(amounts).toEqual([21_000]);
    const invoice = await first((scope) => balanceInvoice(scope, prepared.invoice.invoiceId));
    expect(invoice?.lines.filter((line) => line.kind === 'fee')).toHaveLength(1);
    expect(invoice?.lines.find((line) => line.kind === 'fee')).toMatchObject({ grossPence: 1500 });
  });

  it('charges the £195 balance, with VAT on every line, and asks the provider for that amount', async () => {
    const prepared = await first((scope) =>
      readyJob(scope, 'deposit_then_balance', pricedLinesOfQuote(QUOTE_204)),
    );
    expect(prepared.invoice).toMatchObject({ totalGrossPence: 20_400, dueOnAcceptancePence: 6_900 });
    const vatBefore = prepared.invoice.vatPence;
    const extraWorkId = randomUUID();
    const { provider, inner, amounts } = asking();

    const extended = await first((scope) => extend(scope, prepared.jobId, extraWorkId));
    const again = await first((scope) => extend(scope, prepared.jobId, extraWorkId));
    expect(extended).toMatchObject({
      extended: true,
      totalGrossPence: 26_400,
      outstandingPence: 19_500,
      balancePayUrl: null,
    });
    expect(again).toMatchObject({ extended: false, totalGrossPence: 26_400, outstandingPence: 19_500 });

    const view = await first((scope) => balanceInvoice(scope, prepared.invoice.invoiceId));
    expect(view.balancePence).toBe(19_500);
    expect(view.paidPence).toBe(6_900);
    expect(view.totalVatPence - vatBefore).toBe(1_000);
    expect(view.lines.every((line) => line.vatRate === 'standard' && line.vatPence > 0)).toBe(true);
    expect(view.lines.reduce((sum, line) => sum + line.vatPence, 0)).toBe(view.totalVatPence);
    // £60 gross contains £10 of VAT. His share is of the £50 net; this does not pay him the £60.
    expect(view.lines.find((line) => line.grossPence === 6_000)).toMatchObject({
      kind: 'labour',
      vatPence: 1_000,
      netPence: 5_000,
    });

    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider, pdf, deliver: recording().deliver, at },
    );
    expect(amounts).toEqual([19_500]);
    expect(presented.balancePence).toBe(19_500);
    expect(presented.payUrl).toMatch(/^https:\/\/pay\.example\.invalid\//);
    const payment = await inner.getPayment(presented.providerReference!);
    expect(payment).toMatchObject({ amountPence: 19_500, status: 'pending', payUrl: presented.payUrl });
  });

  it('reopens a pay-in-full invoice and charges the balance the page shows', async () => {
    const prepared = await first((scope) => readyJob(scope, 'pay_in_full', pricedLinesOfQuote(QUOTE_204)));
    expect(prepared.invoice).toMatchObject({
      totalGrossPence: 19_788,
      discountPence: 612,
      dueOnAcceptancePence: 19_788,
      balancePence: 0,
    });
    const { provider, inner, amounts } = asking();
    const extended = await first((scope) => extend(scope, prepared.jobId, randomUUID()));
    expect(extended).toMatchObject({
      extended: true,
      totalGrossPence: 26_400,
      outstandingPence: 6_612,
      balancePayUrl: null,
    });
    expect(amounts).toEqual([]);
    const row = await first(async (scope) => {
      const [invoice] = await scope.tx
        .select({ discountPence: schema.invoices.discountPence, status: schema.invoices.status })
        .from(schema.invoices)
        .where(eq(schema.invoices.id, prepared.invoice.invoiceId));
      return invoice;
    });
    expect(row).toEqual({ discountPence: 612, status: 'open' });

    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider, pdf, deliver: recording().deliver, at },
    );
    expect(presented.balancePence).toBe(6_612);
    expect(amounts).toEqual([6_612]);
    expect(presented.payUrl).toMatch(/^https:\/\/pay\.example\.invalid\//);

    inner.settlePayment(presented.providerReference!, new Date('2026-10-20T15:00:00Z'));
    const settled = await first((scope) =>
      settle(scope, provider, presented.invoiceId, presented.providerReference),
    );
    expect(settled).toMatchObject({
      outcome: 'recorded',
      payment: { recorded: true, kind: 'balance', invoicePaid: true },
    });
    const view = await first((scope) => balanceInvoice(scope, prepared.invoice.invoiceId));
    expect(view).toMatchObject({ paidPence: 26_400, balancePence: 0 });
  });

  it('leaves a job with no invoice alone, and refuses a total the lines do not make', async () => {
    const bare = await first((scope) => newJob(scope, seeded.first));
    expect(await first((scope) => extend(scope, bare, randomUUID()))).toBeNull();

    const prepared = await first((scope) =>
      readyJob(scope, 'deposit_then_balance', pricedLinesOfQuote(QUOTE_204)),
    );
    await expect(
      first((scope) => extend(scope, prepared.jobId, randomUUID(), ACCEPTED, 26_401)),
    ).rejects.toThrow(MoneyRuleError);
    await expect(
      first((scope) => extend(scope, prepared.jobId, randomUUID(), ACCEPTED, 26_401)),
    ).rejects.toThrow(/do not add up/);
    const small: QuotedLine = {
      category: 'general_fixing',
      labourPence: 1_000,
      materialsPence: 0,
      adjustmentPence: 0,
      vatRateBps: 2000,
    };
    const paidUp = await first((scope) => readyJob(scope, 'pay_in_full', pricedLinesOfQuote(QUOTE_204)));
    await expect(first((scope) => extend(scope, paidUp.jobId, randomUUID(), [small], 1_000))).rejects.toThrow(
      /already paid/,
    );
    const view = await first((scope) => balanceInvoice(scope, prepared.invoice.invoiceId));
    expect(view.totalGrossPence).toBe(20_400);
    const full = await first((scope) => balanceInvoice(scope, paidUp.invoice.invoiceId));
    expect(full.totalGrossPence).toBe(19_788);
  });
});

// Intent: docs/cutover.md, "Opening invoice payment links".
describe('collecting opening invoices', () => {
  const opening = (customerPartyId = seeded.first.parties.customer, dueOn = '2026-09-14') =>
    first(async (scope) => {
      const prepared = await readyJob(scope, 'deposit_then_balance', REPAIR_LINES, customerPartyId);
      await scope.tx
        .update(schema.invoices)
        .set({ balancePresentedAt: new Date('2026-09-01T00:00:00Z'), balanceDueOn: dueOn })
        .where(
          and(
            eq(schema.invoices.businessId, scope.businessId),
            eq(schema.invoices.id, prepared.invoice.invoiceId),
          ),
        );
      await appendEvent(scope, {
        type: 'invoice.issued',
        actor: TEST,
        subjectId: prepared.invoice.invoiceId,
        payload: {
          jobId: prepared.jobId,
          paymentOption: 'deposit_then_balance',
          totalGrossPence: prepared.invoice.totalGrossPence,
          vatPence: prepared.invoice.vatPence,
          dueOnAcceptancePence: prepared.invoice.dueOnAcceptancePence,
          cisInScope: false,
        },
        idempotencyKey: `cutover:invoices:${prepared.invoice.invoiceId}`,
      });
      return prepared;
    });

  it.each(
    [null, 7, 14, 21].flatMap((step) =>
      (['whatsapp', 'email'] as const).map((channel) => ({ step, channel })),
    ),
  )('keeps unknown $channel notice at step $step unresolved', async ({ step, channel }) => {
    const blocked = () => {
      throw new Error('SYNTHETIC_EXTERNAL_TRANSPORT_BLOCKED');
    };
    vi.stubGlobal('fetch', blocked);
    vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(blocked);
    try {
      const phone = `+447700900${800 + (step ?? 0) + (channel === 'email' ? 30 : 0)}`;
      const inbound = await receiveMessage(
        t.db,
        seeded.first,
        {
          channel: 'whatsapp',
          from: `whatsapp:${phone}`,
          to: `whatsapp:${seeded.first.businessPhone}`,
          body: 'Please send my invoice.',
          providerMessageId: `SMunknown-invoice-${randomUUID()}`,
        },
        { now: () => at },
      );
      if (inbound.outcome !== 'recorded') throw new Error('missing customer');
      if (channel === 'email')
        await first((scope) =>
          addIdentifier(scope, {
            partyId: inbound.partyId,
            address: { kind: 'email', value: `unknown-invoice-${randomUUID()}@example.invalid` },
            source: 'staff',
            by: TEST,
          }),
        );
      const prepared = await opening(inbound.partyId);
      const invoiceId = prepared.invoice.invoiceId;
      const providers = createFakeProviders(`unknown-${invoiceId}`);
      const whatsapp = providers.messaging.sendWhatsApp.bind(providers.messaging);
      const email = providers.email.sendEmail.bind(providers.email);
      providers.messaging.sendWhatsApp = async (wire) => {
        await whatsapp(wire);
        throw new Error('synthetic acceptance response lost');
      };
      providers.email.sendEmail = async (wire) => {
        await email(wire);
        throw new Error('synthetic acceptance response lost');
      };
      const gate = { providers, now: () => at };
      let sent: BalanceNotice[] = [];
      const deliver = async (notices: BalanceNotice[]) => {
        sent = notices.filter((notice) => notice.channel === channel);
        expect(sent).toHaveLength(1);
        await sendBalanceNotices(t.db, seeded.first, sent, gate);
      };
      const provider = createFakePaymentProvider();
      const input = { invoiceId, by: TEST, dryRun: false };
      await requestOpeningBalances(t.db, seeded.first, input, {
        provider,
        at,
        deliver: step === null ? deliver : recording().deliver,
      });
      if (step !== null)
        await runInvoiceReminder(
          t.db,
          seeded.first,
          { invoiceId, step: step as 7 | 14 | 21, now: at },
          { deliver },
        );
      await sendBalanceNotices(t.db, seeded.first, sent, gate);
      expect(providers.messaging.sent.length + providers.email.sent.length).toBe(1);
      expect(
        await first((scope) =>
          scope.tx.select().from(schema.invoices).where(eq(schema.invoices.id, invoiceId)),
        ),
      ).toMatchObject([{ balanceUndeliveredAt: null }]);
      const outbound = await t.admin<{ status: string }>(
        `select status from turns where conversation_id = $1 and direction = 'outbound'`,
        [inbound.conversationId],
      );
      expect(outbound).toEqual([{ status: 'unknown' }]);
      // No card while the receipt may still come; the wait for it is queued (the founder's decision of
      // 18 Nov 2026), and Ben is carded only if it is still unknown then.
      const cards = await first((scope) => listOpenExceptions(scope));
      expect(cards.filter((card) => card.conversationId === inbound.conversationId)).toEqual([]);
      expect(
        await t.admin(
          `select id from queue.jobs where business_id = $1 and type = 'desk.delivery_unknown_due'`,
          [seeded.first.businessId],
        ),
      ).not.toEqual([]);
      for (const dryRun of [true, false])
        expect(
          await requestOpeningBalances(
            t.db,
            seeded.first,
            { ...input, dryRun },
            { provider, at, deliver: recording().deliver },
          ),
        ).toMatchObject([{ invoiceId, outcome: 'already_linked', pendingNotice: true }]);
      expect(
        await first((scope) =>
          scope.tx
            .select()
            .from(schema.events)
            .where(
              and(
                eq(schema.events.subjectId, invoiceId),
                eq(schema.events.type, 'invoice.notice_undelivered'),
              ),
            ),
        ),
      ).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it.each([null, 7, 14, 21] as const)(
    'reports a pending notice for step %s in preview and collection',
    async (step) => {
      await first(async (scope) => {
        for (const consent of await optOutsOfParty(scope, seeded.first.parties.customer))
          await liftOptOut(scope, { consentId: consent.consentId, by: TEST });
      });
      const prepared = await opening();
      const invoiceId = prepared.invoice.invoiceId;
      const provider = createFakePaymentProvider();
      const providers = createFakeProviders();
      let signalEntered!: () => void;
      const entered = new Promise<void>((resolve) => {
        signalEntered = resolve;
      });
      let resumeDelivery!: () => void;
      const resume = new Promise<void>((resolve) => {
        resumeDelivery = resolve;
      });
      let calls = 0;
      let transported = false;
      providers.email.sendEmail = async () => {
        calls += 1;
        transported = true;
        return { id: `pending-test:${invoiceId}` };
      };
      // Pause settlement after the transport's currentness transaction has released its locks.
      const db = new Proxy(t.db, {
        get(target, key) {
          if (key === 'transaction')
            return async (...args: Parameters<Database['transaction']>) => {
              if (transported) {
                transported = false;
                signalEntered();
                await resume;
              }
              return target.transaction(...args);
            };
          const value: unknown = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const gate = { providers, now: () => at };
      let sending: ReturnType<typeof sendMessage> | undefined;
      let message: Parameters<typeof sendMessage>[2] | undefined;
      const pauseDelivery = async (notices: BalanceNotice[]) => {
        const notice = notices.find((item) => item.channel === 'email')!;
        message = {
          preparedThrough: notice.preparedThrough,
          sender: notice.sender,
          approver: 'system:opening_invoice',
          channel: notice.channel,
          toPartyId: notice.toPartyId,
          jobId: notice.jobId,
          body: notice.body,
          subject: notice.subject,
          idempotencyKey: notice.idempotencyKey,
        };
        sending = sendMessage(db, seeded.first, message, gate);
        await Promise.race([
          entered,
          sending.then(() => {
            throw new Error('send did not reach the fake provider');
          }),
        ]);
      };
      const input = { invoiceId, by: TEST, dryRun: false };
      try {
        const linked = await requestOpeningBalances(t.db, seeded.first, input, {
          provider,
          at,
          deliver: step === null ? pauseDelivery : recording().deliver,
        });
        expect(linked[0]?.pendingNotice).toBe(step === null);
        if (step !== null)
          await runInvoiceReminder(
            t.db,
            seeded.first,
            { invoiceId, step, now: at },
            { deliver: pauseDelivery },
          );
        expect(await sendMessage(t.db, seeded.first, message!, gate)).toMatchObject({
          outcome: 'pending',
          duplicate: true,
        });
        for (const dryRun of [true, false]) {
          const items = await requestOpeningBalances(
            t.db,
            seeded.first,
            { ...input, dryRun },
            {
              provider,
              at,
              deliver: recording().deliver,
            },
          );
          expect(API_ROUTES.openingBalances.response.parse({ items }).items).toMatchObject([
            { invoiceId, outcome: 'already_linked', pendingNotice: true },
          ]);
        }
        expect(calls).toBe(1);
      } finally {
        resumeDelivery();
        await sending;
      }
      expect(
        await requestOpeningBalances(
          t.db,
          seeded.first,
          { ...input, dryRun: true },
          {
            provider,
            at,
            deliver: recording().deliver,
          },
        ),
      ).toMatchObject([{ invoiceId, pendingNotice: false }]);
    },
  );

  it.each(['initial', 'reminder'] as const)(
    'keeps an uncontactable opening balance visible on %s collection',
    async (path) => {
      const customerPartyId = await first((scope) => createParty(scope, { createdFrom: 'import', by: TEST }));
      const prepared = await opening(customerPartyId);
      const invoiceId = prepared.invoice.invoiceId;
      const sent = recording();
      if (path === 'initial') {
        const deps = { provider: createFakePaymentProvider(), deliver: sent.deliver, at };
        const input = { invoiceId, by: TEST, dryRun: true };
        expect(await requestOpeningBalances(t.db, seeded.first, input, deps)).toMatchObject([
          { outcome: 'would_send', channels: [] },
        ]);
        expect(
          (await first((scope) => balanceExceptions(scope, at))).find((row) => row.invoiceId === invoiceId)
            ?.reason,
        ).toBe('no_payment_link');
        expect(
          await requestOpeningBalances(t.db, seeded.first, { ...input, dryRun: false }, deps),
        ).toMatchObject([{ outcome: 'linked', channels: [] }]);
        await requestOpeningBalances(t.db, seeded.first, { ...input, dryRun: false }, deps);
      } else {
        await first(async (scope) => {
          await scope.tx
            .update(schema.invoices)
            .set({
              balancePayUrl: 'https://pay.example.invalid/opening',
              balanceProvider: 'fake',
              balanceProviderReference: `test_opening:${invoiceId}`,
            })
            .where(eq(schema.invoices.id, invoiceId));
          await appendEvent(scope, {
            type: 'invoice.balance_presented',
            actor: TEST,
            subjectId: invoiceId,
            payload: {
              jobId: prepared.jobId,
              balancePence: prepared.invoice.balancePence,
              dueOn: '2026-09-14',
            },
            idempotencyKey: `test:invoice.balance_presented:${invoiceId}`,
          });
        });
        for (const step of [7, 14, 21] as const)
          expect(
            await runInvoiceReminder(
              t.db,
              seeded.first,
              { invoiceId, step, now: at },
              { deliver: sent.deliver },
            ),
          ).toMatchObject({ sent: 0 });
      }
      expect(sent.notices).toHaveLength(0);
      expect(
        (await first((scope) => balanceExceptions(scope, at))).find((row) => row.invoiceId === invoiceId)
          ?.reason,
      ).toBe('undelivered');
      const events = await first((scope) =>
        scope.tx
          .select()
          .from(schema.events)
          .where(
            and(eq(schema.events.subjectId, invoiceId), eq(schema.events.type, 'invoice.notice_undelivered')),
          ),
      );
      expect(events).toHaveLength(1);
    },
  );

  it('previews without IO, links once, restarts cadence and settles through the normal payment path', async () => {
    await first(async (scope) => {
      for (const consent of await optOutsOfParty(scope, seeded.first.parties.customer))
        await liftOptOut(scope, { consentId: consent.consentId, by: TEST });
    });
    const prepared = await opening();
    const invoiceId = prepared.invoice.invoiceId;
    const { provider, requests } = countingProvider();
    const sent = recording();
    const input = { invoiceId, by: TEST, dryRun: true };
    const deps = { provider, deliver: sent.deliver, at };
    expect(await requestOpeningBalances(t.db, seeded.first, input, deps)).toMatchObject([
      { outcome: 'would_send', channels: ['email', 'whatsapp'] },
    ]);
    expect(requests()).toBe(0);
    expect(sent.notices).toHaveLength(0);
    expect(
      (await first((scope) => balanceExceptions(scope, at))).find((r) => r.invoiceId === invoiceId)?.reason,
    ).toBe('no_payment_link');
    await expect(requestOpeningBalances(t.db, seeded.second, input, deps)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(await requestOpeningBalances(t.db, seeded.first, { ...input, dryRun: false }, deps)).toMatchObject(
      [{ outcome: 'linked' }],
    );
    expect(await requestOpeningBalances(t.db, seeded.first, { ...input, dryRun: false }, deps)).toMatchObject(
      [{ outcome: 'already_linked' }],
    );
    expect(requests()).toBe(1);
    expect(sent.notices[0]?.body).toContain('Pay here:');
    const view = await first((scope) => balanceInvoice(scope, invoiceId));
    expect(view.presentedAt).toEqual(at);
    expect(
      (await first((scope) => balanceExceptions(scope, at))).some((r) => r.invoiceId === invoiceId),
    ).toBe(false);
    const queued = await first((scope) =>
      scope.tx
        .select()
        .from(queueSchema.queueJobs)
        .where(eq(queueSchema.queueJobs.businessId, seeded.first.businessId)),
    );
    const reminders = queued.filter((r) => (r.payload as { invoiceId?: string }).invoiceId === invoiceId);
    expect(reminders).toHaveLength(4);
    expect(reminders.map((r) => r.runAt.getTime()).sort()).toEqual(
      [7, 14, 21, 30].map((step) => at.getTime() + step * DAY),
    );
    const [stored] = await first((scope) =>
      scope.tx.select().from(schema.invoices).where(eq(schema.invoices.id, invoiceId)),
    );
    // countingProvider wraps the seam, so settle using a provider-shaped successful answer.
    await first((scope) =>
      settleBalancePayment(scope, {
        invoiceId,
        by: TEST,
        provider: provider.name,
        payment: {
          reference: stored!.balanceProviderReference!,
          status: 'succeeded',
          amountPence: view.balancePence,
          payUrl: view.payUrl!,
          succeededAt: at,
          expiresAt: null,
        },
      }),
    );
    expect((await first((scope) => balanceInvoice(scope, invoiceId))).balancePence).toBe(0);
  });

  // An old invoice marked sent is no proof the customer received it, so a date they may never have
  // seen must not make Handy OS's first request, or the reminder after it, read as overdue.
  it.each([
    { old: 'had passed', earlier: '2026-09-14', dueOn: '2026-10-26', words: '26 October 2026' },
    { old: 'fell inside the term', earlier: '2026-10-20', dueOn: '2026-10-26', words: '26 October 2026' },
    { old: 'is later than the term', earlier: '2026-11-30', dueOn: '2026-11-30', words: '30 November 2026' },
  ])(
    'asks for an opening balance whose old due date $old with the full term or longer',
    async ({ earlier, dueOn, words }) => {
      await first(async (scope) => {
        for (const consent of await optOutsOfParty(scope, seeded.first.parties.customer))
          await liftOptOut(scope, { consentId: consent.consentId, by: TEST });
      });
      const invoiceId = (await opening(seeded.first.parties.customer, earlier)).invoice.invoiceId;
      const { provider, requests } = countingProvider();
      const sent = recording();
      const link = (linkedAt: Date) =>
        requestOpeningBalances(
          t.db,
          seeded.first,
          { invoiceId, by: TEST, dryRun: false },
          { provider, deliver: sent.deliver, at: linkedAt },
        );
      await link(at);
      expect((await first((scope) => balanceInvoice(scope, invoiceId))).dueOn).toBe(dueOn);
      expect(sent.notices[0]?.body).toContain(`is due by ${words}.`);
      const [presented] = await first((scope) =>
        scope.tx
          .select({ payload: schema.events.payload })
          .from(schema.events)
          .where(
            and(eq(schema.events.subjectId, invoiceId), eq(schema.events.type, 'invoice.balance_presented')),
          ),
      );
      expect(presented?.payload).toMatchObject({ dueOn });

      const reminded = recording();
      await runInvoiceReminder(
        t.db,
        seeded.first,
        { invoiceId, step: 7, now: new Date(at.getTime() + 7 * DAY) },
        { deliver: reminded.deliver },
      );
      expect(reminded.notices[0]?.body).toMatch(/^Friendly reminder\./);

      expect(await link(new Date(at.getTime() + 20 * DAY))).toMatchObject([{ outcome: 'already_linked' }]);
      expect((await first((scope) => balanceInvoice(scope, invoiceId))).dueOn).toBe(dueOn);
      expect(requests()).toBe(1);
    },
  );

  it('escalates a linked opening invoice from day 7 after STOP and resumes after lifting it', async () => {
    const prepared = await opening();
    const invoiceId = prepared.invoice.invoiceId;
    const { provider } = countingProvider();
    const sent = recording();
    await requestOpeningBalances(
      t.db,
      seeded.first,
      { invoiceId, by: TEST, dryRun: false },
      { provider, deliver: sent.deliver, at },
    );
    const consent = await first((scope) =>
      recordOptOut(scope, {
        partyId: seeded.first.parties.customer,
        identifierId: seeded.first.customerPhoneIdentifierId,
        scope: 'marketing',
        by: TEST,
      }),
    );
    const exceptionsAt = (days: number) =>
      first((scope) => balanceExceptions(scope, new Date(at.getTime() + days * DAY)));
    expect((await exceptionsAt(6)).find((row) => row.invoiceId === invoiceId)).toBeUndefined();
    expect((await exceptionsAt(7)).find((row) => row.invoiceId === invoiceId)).toMatchObject({
      reason: 'do_not_contact',
      daysSincePresented: 7,
    });
    const reminder = () =>
      runInvoiceReminder(
        t.db,
        seeded.first,
        { invoiceId, step: 7, now: new Date(at.getTime() + 7 * DAY) },
        { deliver: sent.deliver },
      );
    expect(await reminder()).toMatchObject({ sent: 0, skipped: 'suppressed' });
    await first((scope) => liftOptOut(scope, { consentId: consent.consentId, by: TEST }));
    expect((await exceptionsAt(7)).find((row) => row.invoiceId === invoiceId)).toBeUndefined();
    expect(await reminder()).toMatchObject({ sent: 2, skipped: null });
    expect(sent.notices.at(-1)?.sender).toBe('system.opening_invoice');
  });

  // HAO-1956: a customer who replied NO REMINDERS refused quote reminders only; what they owe is
  // chased as ever, from the opening notice on.
  it('sends the opening invoice and its reminder to a customer who had refused quote reminders', async () => {
    const prepared = await opening();
    const invoiceId = prepared.invoice.invoiceId;
    const { provider, requests } = countingProvider();
    const sent = recording();
    let refusal!: { consentId: string };
    await first(async (scope) => {
      refusal = await recordOptOut(scope, {
        partyId: seeded.first.parties.customer,
        identifierId: seeded.first.customerPhoneIdentifierId,
        scope: 'marketing',
        by: TEST,
      });
      await recordReminderRefusal(scope, {
        consentId: refusal.consentId,
        partyId: seeded.first.parties.customer,
        turnId: randomUUID(),
        by: TEST,
      });
    });
    expect(
      await requestOpeningBalances(
        t.db,
        seeded.first,
        { invoiceId, by: TEST, dryRun: false },
        { provider, deliver: sent.deliver, at },
      ),
    ).toMatchObject([{ outcome: 'linked', channels: ['email', 'whatsapp'] }]);
    expect(requests()).toBe(1);
    expect(sent.notices.map((notice) => [notice.kind, notice.channel, notice.sender])).toEqual([
      ['invoice', 'email', 'system.opening_invoice'],
      ['invoice', 'whatsapp', 'system.opening_invoice'],
    ]);
    expect(
      (await first((scope) => balanceExceptions(scope, new Date(at.getTime() + 7 * DAY)))).find(
        (row) => row.invoiceId === invoiceId,
      )?.reason,
    ).not.toBe('do_not_contact');
    expect(
      await runInvoiceReminder(
        t.db,
        seeded.first,
        { invoiceId, step: 7, now: new Date(at.getTime() + 7 * DAY) },
        { deliver: sent.deliver },
      ),
    ).toMatchObject({ sent: 2, skipped: null });
    expect(sent.notices.slice(2).map((notice) => [notice.kind, notice.channel])).toEqual([
      ['reminder', 'email'],
      ['reminder', 'whatsapp'],
    ]);
    await first((scope) => liftOptOut(scope, { consentId: refusal.consentId, by: TEST }));
  });

  it('skips every live opt-out, including STOP, and suppresses later reminders', async () => {
    const prepared = await opening();
    const invoiceId = prepared.invoice.invoiceId;
    const { provider, requests } = countingProvider();
    const sent = recording();
    const consent = await first((scope) =>
      recordOptOut(scope, {
        partyId: seeded.first.parties.customer,
        identifierId: seeded.first.customerPhoneIdentifierId,
        scope: 'marketing',
        by: TEST,
      }),
    );
    const result = await requestOpeningBalances(
      t.db,
      seeded.first,
      { invoiceId, by: TEST, dryRun: false },
      { provider, deliver: sent.deliver, at },
    );
    expect(result).toMatchObject([{ outcome: 'opted_out', channels: [] }]);
    expect(requests()).toBe(0);
    expect(sent.notices).toHaveLength(0);
    expect(
      await runInvoiceReminder(
        t.db,
        seeded.first,
        { invoiceId, step: 7, now: at },
        { deliver: sent.deliver },
      ),
    ).toMatchObject({ sent: 0, skipped: 'suppressed' });
    await first((scope) => liftOptOut(scope, { consentId: consent.consentId, by: TEST }));
  });
});

describe('a paid arrival window ended by a move into an evening', () => {
  // Intent (the captain, 16 Dec 2026): the window's credit and the £20 evening fee are settled apart.
  // A £25 window and an unrelated £25 line of the same price share the invoice; only the window goes.
  const WINDOW_25: QuotedLine = {
    category: 'general_fixing',
    labourPence: 2_500,
    materialsPence: 0,
    adjustmentPence: 0,
    vatRateBps: 2000,
    option: 'arrival_window',
  };
  const SAME_PRICE_WORK: QuotedLine = { ...WINDOW_25, option: undefined };

  it('removes the marked window, keeps the equal-priced work, and credits the window apart from the evening', async () => {
    const prepared = await first((scope) =>
      readyJob(scope, 'deposit_then_balance', pricedLinesOfQuote([...QUOTE_204, WINDOW_25, SAME_PRICE_WORK])),
    );
    const total = prepared.invoice.totalGrossPence;
    expect(total).toBe(20_400 + 2_500 + 2_500);
    await first((scope) =>
      pay(scope, prepared.invoice.invoiceId, total - prepared.invoice.dueOnAcceptancePence, at),
    );
    const move = (input: {
      chargePence: number;
      refundPence: number;
      windowPence?: number;
      windowRefundedPence?: number;
    }) =>
      first((scope) =>
        moveEveningOnInvoice(
          scope,
          { jobId: prepared.jobId, changeId: randomUUID(), by: TEST, ...input },
          at,
        ),
      );
    const persisted = () =>
      first(async (scope) => {
        const [row] = await scope.tx
          .select({ lines: schema.invoices.lines, total: schema.invoices.totalGrossPence })
          .from(schema.invoices)
          .where(eq(schema.invoices.id, prepared.invoice.invoiceId));
        return row!;
      });
    const credits = (lines: { category: string; grossPence: number }[]) =>
      lines
        .filter((line) => line.category === 'window_refund' || line.category === 'evening_fee')
        .map((line) => [line.category, line.grossPence]);

    // In: the window goes, £20 is charged, £5 of the £25 window goes back.
    expect(await move({ chargePence: 2_000, refundPence: 0, windowPence: 2_500 })).toEqual({
      refundDuePence: 500,
      windowRefundPence: 500,
    });
    const afterIn = await persisted();
    expect(afterIn.lines.some((line) => line.option === 'arrival_window')).toBe(false);
    expect(afterIn.lines.filter((line) => line.kind === 'labour' && line.grossPence === 2_500)).toHaveLength(
      1,
    );
    expect(credits(afterIn.lines)).toEqual([
      ['window_refund', 500],
      ['evening_fee', 2_000],
    ]);
    expect(afterIn.total).toBe(total - 2_500 + 500 + 2_000);

    // Out again with the £5 card open: only the evening's £20 is due, and the window credit stays.
    expect(await move({ chargePence: 0, refundPence: 2_000, windowRefundedPence: 500 })).toEqual({
      refundDuePence: 2_000,
      windowRefundPence: 0,
    });
    const afterOut = await persisted();
    expect(credits(afterOut.lines)).toEqual([
      ['window_refund', 500],
      ['evening_fee', 2_000],
    ]);
  });
});
