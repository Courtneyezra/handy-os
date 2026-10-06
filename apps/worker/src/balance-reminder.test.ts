/**
 * The balance reminder, run by the worker through the outbound gate: email goes, a shut WhatsApp
 * window falls back to SMS without blocking the email, and day 30 sends nothing.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
  createFakePaymentProvider,
  issueInvoice,
  setMoneySetting,
} from '@handy-os/money';
import { addCompletionPhoto, newJob, pay, REPAIR_LINES, TEST } from '@handy-os/money/testing';
import { createFakeNotifier } from '@handy-os/orchestration/testing';
import { sendBalanceNotice } from './balance-notice';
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

describe('the balance reminder on the queue', () => {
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
        deliver: (notice) => sendBalanceNotice(t.db, seeded.first, notice, comms),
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
      { provider: payments, deliver: async () => {}, at },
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

  it('sends the named WhatsApp template when the window is shut, and does not also text', async () => {
    const business = seeded.second;
    const at = new Date(Date.now() + 2 * DAY);
    await withBusiness(t.db, business, async (scope) => {
      await liftOptOut(scope, { consentId: business.consentId, by: TEST });
      await setMoneySetting(scope, 'invoice.whatsapp_template', 'HXinvoice', TEST);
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
    const providers = createFakeProviders();
    await completeJob(
      t.db,
      business,
      { jobId: prepared.jobId, by: TEST },
      {
        provider: createFakePaymentProvider(),
        deliver: (notice) => sendBalanceNotice(t.db, business, notice, { providers, now: () => at }),
        at,
      },
    );
    expect(providers.email.sent).toHaveLength(1);
    expect(providers.messaging.sent).toEqual([
      expect.objectContaining({ channel: 'whatsapp', template: { id: 'HXinvoice' } }),
    ]);
  });

  it('raises the invoice when WhatsApp and SMS both refuse', async () => {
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
    const providers = createFakeProviders('-refused');
    providers.messaging.failNext('whatsapp', seeded.first.customerPhone, null);
    providers.messaging.failNext('sms', seeded.first.customerPhone, null);
    await completeJob(
      t.db,
      seeded.first,
      { jobId: prepared.jobId, by: TEST },
      {
        provider: createFakePaymentProvider(),
        deliver: (notice) => sendBalanceNotice(t.db, seeded.first, notice, { providers, now: () => at }),
        at,
      },
    );
    expect(providers.email.sent).toHaveLength(1);
    expect(providers.messaging.sent).toHaveLength(0);
    const listed = await withBusiness(t.db, seeded.first, (scope) => balanceExceptions(scope, at));
    expect(listed.find((row) => row.invoiceId === prepared.invoiceId)).toEqual(
      expect.objectContaining({ invoiceId: prepared.invoiceId, reason: 'undelivered' }),
    );
  });
});
