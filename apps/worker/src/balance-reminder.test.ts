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
import { withBusiness } from '@handy-os/db';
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
import { addCompletionPhoto, newJob, pay, REPAIR_LINES, TEST } from '@handy-os/money/testing';
import { createFakeNotifier } from '@handy-os/orchestration/testing';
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
      notifier: createFakeNotifier(),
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
      notifier: createFakeNotifier(),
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
      notifier: createFakeNotifier(),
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
    expect(await worker.runDue()).toMatchObject({ done: 1 });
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
      notifier: createFakeNotifier(),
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
