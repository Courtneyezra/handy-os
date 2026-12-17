/**
 * The balance reminder, run by the worker through the outbound gate: email goes, a shut WhatsApp
 * window falls back to SMS without blocking the email, the named template goes with its variables
 * only while the window is shut, a notice that reached nobody is the operator's, and day 30 sends
 * nothing.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { liftOptOut } from '@handy-os/identity';
import {
  balanceExceptions,
  completeJob,
  createFakeDocumentStore,
  createFakePaymentProvider,
  issueInvoice,
  setMoneySetting,
} from '@handy-os/money';
import {
  addValidatedCompletion,
  addCompletionPhoto,
  newJob,
  pay,
  REPAIR_LINES,
  TEST,
} from '@handy-os/money/testing';
import { createQuoteLink } from '@handy-os/quoting';
import { priceTestJob } from '@handy-os/quoting/testing';
import { sendBalanceNotices } from './balance-notice';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const DAY = 86_400_000;
const pdf = { documents: createFakeDocumentStore(), publicBaseUrl: 'https://api.example.invalid' };

describe('the balance reminder on the queue', () => {
  it('retries queued presentation after a provider failure and delivers one invoice after a notice failure', async () => {
    const at = new Date(Date.now() + 100 * DAY);
    const business = seeded.first;
    const jobId = await withBusiness(t.db, business, async (scope) => {
      await liftOptOut(scope, { consentId: business.consentId, by: TEST });
      const jobId = await newJob(scope, business);
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, at);
      await addCompletionPhoto(scope, jobId);
      await addValidatedCompletion(scope, jobId);
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'done', progressStep: 'complete' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.progress_reported',
        actor: TEST,
        subjectId: jobId,
        payload: { step: 'complete' },
        idempotencyKey: `test:job.progress_reported:${jobId}:complete`,
        jobId,
      });
      return jobId;
    });
    const payments = createFakePaymentProvider();
    const providers = createFakeProviders('-presentation');
    const requestPayment = payments.requestPayment;
    let providerAttempts = 0;
    payments.requestPayment = async (request) => {
      if (++providerAttempts === 1) throw new Error('temporary payment outage');
      return requestPayment(request);
    };
    const handler = queueHandlers({
      db: t.db,
      payments,
      comms: { providers },
      invoicePdf: pdf,
    })['invoice.present'];
    const work = {
      id: randomUUID(),
      businessId: business.businessId,
      type: 'invoice.present' as const,
      payload: { jobId },
      attempt: 1,
    };
    await expect(handler(work, at)).rejects.toThrow('temporary payment outage');
    await expect(
      completeJob(
        t.db,
        business,
        { jobId, by: TEST },
        {
          provider: payments,
          pdf,
          at,
          deliver: async () => {
            throw new Error('process stopped before notice delivery');
          },
        },
      ),
    ).rejects.toThrow('process stopped before notice delivery');
    await handler(work, at);
    await handler(work, at);
    expect(providerAttempts).toBe(2);
    expect(providers.email.sent).toHaveLength(1);
    const invoices = await t.admin<{ balance_provider_reference: string }>(
      'select balance_provider_reference from invoices where business_id = $1 and job_id = $2',
      [business.businessId, jobId],
    );
    expect(invoices).toHaveLength(1);
    expect(invoices[0]?.balance_provider_reference).toBeTruthy();
  });

  it('asks for the balance with her quote page as the way back, once she has a quote link', async () => {
    const at = new Date(Date.now() + 101 * DAY);
    const business = seeded.first;
    const { jobId, token } = await withBusiness(t.db, business, async (scope) => {
      await liftOptOut(scope, { consentId: business.consentId, by: TEST });
      const jobId = await newJob(scope, business);
      await priceTestJob(scope, jobId);
      const [quote] = await scope.tx
        .select({ id: schema.quotes.id })
        .from(schema.quotes)
        .where(and(eq(schema.quotes.businessId, scope.businessId), eq(schema.quotes.jobId, jobId)));
      const { token } = await createQuoteLink(scope, { quoteId: quote!.id, by: TEST });
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, at);
      await addCompletionPhoto(scope, jobId);
      await addValidatedCompletion(scope, jobId);
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'done', progressStep: 'complete' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.progress_reported',
        actor: TEST,
        subjectId: jobId,
        payload: { step: 'complete' },
        idempotencyKey: `test:job.progress_reported:${jobId}:complete`,
        jobId,
      });
      return { jobId, token };
    });
    const payments = createFakePaymentProvider();
    const returnUrls: Array<string | undefined> = [];
    const requestPayment = payments.requestPayment;
    payments.requestPayment = (request) => {
      returnUrls.push(request.returnUrl);
      return requestPayment(request);
    };
    const handler = queueHandlers({
      db: t.db,
      payments,
      comms: { providers: createFakeProviders('-return') },
      invoicePdf: pdf,
      webBaseUrl: 'https://app.example.invalid/',
    })['invoice.present'];
    await handler(
      {
        id: randomUUID(),
        businessId: business.businessId,
        type: 'invoice.present',
        payload: { jobId },
        attempt: 1,
      },
      at,
    );
    expect(returnUrls).toEqual([`https://app.example.invalid/quote/${token}?paid=1`]);
  });

  it('sends the invoice and the three reminders, and uses SMS when WhatsApp is shut', async () => {
    const at = new Date(Date.now() + 2 * DAY);
    await withBusiness(t.db, seeded.first, (scope) =>
      liftOptOut(scope, { consentId: seeded.first.consentId, by: TEST }),
    );
    const prepared = await withBusiness(t.db, seeded.first, async (scope) => {
      const jobId = await newJob(scope, seeded.first);
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, at);
      await addCompletionPhoto(scope, jobId);
      await addValidatedCompletion(scope, jobId);
      return { jobId, invoiceId: invoice.invoiceId };
    });

    const providers = createFakeProviders();
    const payments = createFakePaymentProvider();
    let now = at;
    const comms = { providers, now: () => now };
    await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      {
        provider: payments,
        pdf,
        deliver: (notices) => sendBalanceNotices(t.db, seeded.first, notices, comms),
        at,
      },
    );
    expect(providers.email.sent).toHaveLength(1);
    expect(providers.email.sent[0]?.subject).toMatch(/Invoice INV-/);
    expect(providers.messaging.sent).toEqual([expect.objectContaining({ channel: 'sms' })]);

    await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      { provider: payments, pdf, deliver: async () => {}, at },
    );
    expect(providers.email.sent).toHaveLength(1);

    const handlers = queueHandlers({
      db: t.db,
      payments,
      comms,
    });
    await expect(
      handlers['invoice.remind'](
        {
          id: randomUUID(),
          businessId: seeded.first.businessId,
          type: 'invoice.remind',
          payload: { invoiceId: prepared.invoiceId, step: 7 },
          attempt: 1,
        },
        now,
      ),
    ).resolves.toMatchObject({ sent: 2 });
    expect(providers.email.sent).toHaveLength(2);
    expect(providers.messaging.sent.filter((message) => message.channel === 'sms')).toHaveLength(2);

    const withoutComms = queueHandlers({
      db: t.db,
      payments: createFakePaymentProvider(),
    });
    await expect(
      withoutComms['invoice.remind'](
        {
          id: randomUUID(),
          businessId: seeded.first.businessId,
          type: 'invoice.remind',
          payload: { invoiceId: prepared.invoiceId, step: 14 },
          attempt: 1,
        },
        now,
      ),
    ).rejects.toThrow(/channel providers/);

    const worker = createWorker({
      db: t.db,
      handlers,
      clock: () => now,
    });
    now = new Date(at.getTime() + 7 * DAY);
    // The reminder, and the quoted job's posting to the handymen's Feed, which is due by now too.
    expect(await worker.runDue()).toMatchObject({ done: 2 });
    expect(providers.email.sent).toHaveLength(2);

    now = new Date(at.getTime() + 14 * DAY);
    expect(await worker.runDue()).toMatchObject({ done: 1 });
    now = new Date(at.getTime() + 21 * DAY);
    expect(await worker.runDue()).toMatchObject({ done: 1 });
    now = new Date(at.getTime() + 30 * DAY);
    expect(await worker.runDue()).toMatchObject({ done: 1 });
    expect(providers.email.sent).toHaveLength(4);
    expect(providers.messaging.sent.filter((message) => message.channel === 'sms')).toHaveLength(4);
    expect(providers.messaging.sent.filter((message) => message.channel === 'whatsapp')).toHaveLength(0);
    expect(
      providers.email.sent
        .map((message) => message.subject)
        .every((subject) => /Invoice/.test(subject ?? '')),
    ).toBe(true);
  });

  it('sends the named WhatsApp template with its variables when the window is shut, and does not also text', async () => {
    const business = seeded.second;
    const at = new Date(Date.now() + 2 * DAY);
    await withBusiness(t.db, business, async (scope) => {
      await liftOptOut(scope, { consentId: business.consentId, by: TEST });
      await setMoneySetting(
        scope,
        'invoice.whatsapp_template',
        {
          id: 'HX00000000000000000000000000000003',
          variables: { '1': 'number', '2': 'balance', '3': 'due_on', '4': 'pay_url' },
        },
        TEST,
      );
    });
    const prepared = await withBusiness(t.db, business, async (scope) => {
      const jobId = await newJob(scope, business);
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, at);
      await addCompletionPhoto(scope, jobId);
      await addValidatedCompletion(scope, jobId);
      return { jobId };
    });
    const providers = createFakeProviders('-template');
    const presented = await completeJob(
      t.db,
      business,
      { jobId: prepared.jobId, by: TEST },
      {
        provider: createFakePaymentProvider(),
        pdf,
        deliver: (notices) => sendBalanceNotices(t.db, business, notices, { providers, now: () => at }),
        at,
      },
    );
    const [notice] = presented.notices.filter((one) => one.channel === 'whatsapp');
    expect(providers.email.sent).toHaveLength(1);
    expect(providers.messaging.sent).toEqual([
      expect.objectContaining({
        channel: 'whatsapp',
        template: {
          id: 'HX00000000000000000000000000000003',
          variables: {
            '1': notice!.fields.number,
            '2': '£60.00',
            '3': notice!.fields.due_on,
            '4': presented.payUrl,
          },
        },
      }),
    ]);
    expect(notice!.fields.number).toMatch(/^INV-/);

    // Inside the window the full notice goes as free text, not the template.
    await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${business.customerPhone}`,
        to: `whatsapp:${business.businessPhone}`,
        body: 'Thanks, got it',
        providerMessageId: `SMin${randomUUID().replaceAll('-', '')}`,
        profileName: null,
        media: [],
      },
      { now: () => at },
    );
    await withBusiness(t.db, business, (scope) =>
      setMoneySetting(
        scope,
        'invoice.reminder_whatsapp_template',
        { id: 'HX00000000000000000000000000000004', variables: { '1': 'number' } },
        TEST,
      ),
    );
    const handlers = queueHandlers({
      db: t.db,
      payments: createFakePaymentProvider(),
      comms: { providers },
    });
    await handlers['invoice.remind'](
      {
        id: randomUUID(),
        businessId: business.businessId,
        type: 'invoice.remind',
        payload: { invoiceId: presented.invoiceId, step: 7 },
        attempt: 1,
      },
      new Date(at.getTime() + 60_000),
    );
    const reminder = providers.messaging.sent.at(-1);
    expect(reminder).toMatchObject({ channel: 'whatsapp' });
    expect(reminder && 'template' in reminder ? reminder.template : undefined).toBeUndefined();
    expect(reminder?.body).toMatch(/^Friendly reminder\. Invoice INV-/);
  });

  it('raises the invoice when the email it was sent on did not go', async () => {
    const business = seeded.second;
    const at = new Date(Date.now() + 2 * DAY);
    const prepared = await withBusiness(t.db, business, async (scope) => {
      const jobId = await newJob(scope, business);
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, at);
      await addCompletionPhoto(scope, jobId);
      await addValidatedCompletion(scope, jobId);
      return { jobId, invoiceId: invoice.invoiceId };
    });
    const providers = createFakeProviders('-email');
    providers.email.failNext(business.customerEmail);
    const presented = await completeJob(
      t.db,
      business,
      { jobId: prepared.jobId, by: TEST },
      {
        provider: createFakePaymentProvider(),
        pdf,
        deliver: (notices) =>
          sendBalanceNotices(
            t.db,
            business,
            notices.filter((notice) => notice.channel === 'email'),
            { providers, now: () => at },
          ),
        at,
      },
    );
    expect(presented.notices.map((notice) => notice.channel)).toContain('email');
    expect(providers.email.sent).toHaveLength(0);
    const listed = await withBusiness(t.db, business, (scope) => balanceExceptions(scope, at));
    expect(listed.find((row) => row.invoiceId === prepared.invoiceId)).toEqual(
      expect.objectContaining({ reason: 'undelivered' }),
    );
  });

  it('raises the invoice only when it reached the customer on no channel', async () => {
    const at = new Date(Date.now() + 2 * DAY);
    await withBusiness(t.db, seeded.first, (scope) =>
      liftOptOut(scope, { consentId: seeded.first.consentId, by: TEST }),
    );
    const present = async (providers: ReturnType<typeof createFakeProviders>) => {
      const prepared = await withBusiness(t.db, seeded.first, async (scope) => {
        const jobId = await newJob(scope, seeded.first);
        const invoice = await issueInvoice(scope, {
          jobId,
          lines: REPAIR_LINES,
          paymentOption: 'deposit_then_balance',
          by: TEST,
        });
        await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, at);
        await addCompletionPhoto(scope, jobId);
        await addValidatedCompletion(scope, jobId);
        return { jobId, invoiceId: invoice.invoiceId };
      });
      providers.messaging.failNext('whatsapp', seeded.first.customerPhone, null);
      providers.messaging.failNext('sms', seeded.first.customerPhone, null);
      await completeJob(
        t.db,
        seeded.first,
        { jobId: prepared.jobId, by: TEST },
        {
          provider: createFakePaymentProvider(),
          pdf,
          deliver: (notices) => sendBalanceNotices(t.db, seeded.first, notices, { providers, now: () => at }),
          at,
        },
      );
      const listed = await withBusiness(t.db, seeded.first, (scope) => balanceExceptions(scope, at));
      return listed.find((row) => row.invoiceId === prepared.invoiceId);
    };

    // WhatsApp and SMS refused, but the email went: the customer has the invoice.
    const emailWent = createFakeProviders('-refused');
    expect(await present(emailWent)).toBeUndefined();
    expect(emailWent.email.sent).toHaveLength(1);
    expect(emailWent.messaging.sent).toHaveLength(0);

    // Every channel refused: it is the operator's.
    const nothingWent = createFakeProviders('-nothing');
    nothingWent.email.failNext(seeded.first.customerEmail);
    expect(await present(nothingWent)).toEqual(expect.objectContaining({ reason: 'undelivered' }));
    expect(nothingWent.email.sent).toHaveLength(0);
  });
});

it('rechecks a resolved completion failure from stored signatures and sends the balance without approving a payout', async () => {
  const business = seeded.first;
  const at = new Date('2026-10-12T10:02:00Z');
  const jobId = await withBusiness(t.db, business, async (scope) => {
    const jobId = await newJob(scope, business);
    const invoice = await issueInvoice(scope, {
      jobId,
      lines: REPAIR_LINES,
      paymentOption: 'deposit_then_balance',
      by: TEST,
    });
    await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, at);
    await addCompletionPhoto(scope, jobId);
    await addValidatedCompletion(scope, jobId);
    const [completion] = await scope.tx
      .select()
      .from(schema.jobCompletions)
      .where(
        and(eq(schema.jobCompletions.businessId, scope.businessId), eq(schema.jobCompletions.jobId, jobId)),
      );
    await scope.tx
      .update(schema.jobCompletions)
      .set({ validationStatus: 'failed', validationFailures: ['open_exceptions'] })
      .where(
        and(
          eq(schema.jobCompletions.businessId, scope.businessId),
          eq(schema.jobCompletions.id, completion!.id),
        ),
      );
    await appendEvent(scope, {
      type: 'job.completion_validated',
      actor: TEST,
      subjectId: completion!.id,
      payload: { jobId, passed: false, failures: ['open_exceptions'] },
      idempotencyKey: `test:failed:${jobId}`,
      jobId,
    });
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'verifying', progressStep: 'complete' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: TEST,
      subjectId: jobId,
      payload: { from: 'accepted', to: 'verifying' },
      idempotencyKey: `test:verifying:${jobId}`,
      jobId,
    });
    const pictures = await scope.tx
      .select()
      .from(schema.documents)
      .where(and(eq(schema.documents.businessId, scope.businessId), eq(schema.documents.jobId, jobId)));
    for (const picture of pictures) {
      await scope.tx
        .update(schema.documents)
        .set({ durability: 'stored' })
        .where(and(eq(schema.documents.businessId, scope.businessId), eq(schema.documents.id, picture.id)));
      await appendEvent(scope, {
        type: 'document.recorded',
        actor: TEST,
        subjectId: picture.id,
        payload: { kind: 'after' },
        idempotencyKey: `test:stored:${picture.id}`,
        jobId,
      });
    }
    return jobId;
  });
  const payments = createFakePaymentProvider();
  const providers = createFakeProviders('-completion-recheck');
  const pdf = {
    documents: { ...createFakeDocumentStore(), durability: 'stored' as const },
    publicBaseUrl: 'https://api.example.invalid',
  };
  const handler = queueHandlers({
    db: t.db,
    payments,
    comms: { providers },
    invoicePdf: pdf,
  })['invoice.present'];
  const work = {
    id: randomUUID(),
    businessId: business.businessId,
    type: 'invoice.present' as const,
    payload: { jobId },
    attempt: 1,
  };
  await handler(work, at);
  const sent = providers.email.sent.length;
  await handler(work, at);
  expect(providers.email.sent.length).toBe(sent);
  expect(await t.admin('select validation_status from job_completions where job_id = $1', [jobId])).toEqual([
    { validation_status: 'passed' },
  ]);
  const [invoice] = await t.admin<{ balance_pay_url: string }>(
    'select balance_pay_url from invoices where job_id = $1',
    [jobId],
  );
  expect(invoice?.balance_pay_url).toBeTruthy();
  expect(await t.admin('select id from payouts where job_id = $1', [jobId])).toHaveLength(0);
});

describe('a reminder for an invoice already paid', () => {
  // Intent: HAO-1117 review, "the decision record counts what a rule did": a reminder for a balance the
  // customer paid before it fell due sends nothing, so the queue finishes it without a rule.acted.
  it('finishes a reminder for a balance paid before it fell due without recording a rule action', async () => {
    const at = new Date(Date.now() + 40 * DAY);
    const providers = createFakeProviders();
    const payments = createFakePaymentProvider();
    const prepared = await withBusiness(t.db, seeded.first, async (scope) => {
      await liftOptOut(scope, { consentId: seeded.first.consentId, by: TEST });
      const jobId = await newJob(scope, seeded.first);
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, at);
      await addCompletionPhoto(scope, jobId);
      await addValidatedCompletion(scope, jobId);
      return { jobId, invoice };
    });
    await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      {
        provider: payments,
        pdf,
        deliver: async () => {},
        at,
      },
    );
    // The balance is paid on the day, before the first reminder is due.
    await withBusiness(t.db, seeded.first, (scope) =>
      pay(scope, prepared.invoice.invoiceId, prepared.invoice.balancePence, at),
    );
    const worker = createWorker({
      db: t.db,
      handlers: queueHandlers({ db: t.db, payments, comms: { providers, now: () => at } }),
      clock: () => new Date(at.getTime() + 8 * DAY),
    });
    // Earlier tests' work is due by this clock too: run until the queue is empty.
    for (let round = 0; round < 20; round++) if (!(await worker.runDue()).done) break;
    const [reminder] = await t.admin<{ status: string }>(
      `select status from queue.jobs where dedupe_key = $1`,
      [`invoice.remind:${prepared.invoice.invoiceId}:7`],
    );
    expect(reminder).toEqual({ status: 'done' });
    expect(
      await t.admin(
        `select 1 from events where business_id = $1 and job_id = $2 and type = 'rule.acted'
           and payload->>'rule' = 'invoice.remind'`,
        [seeded.first.businessId, prepared.jobId],
      ),
    ).toEqual([]);
  });
});
