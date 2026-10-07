/**
 * A refund reverses what a job has received: sales and the VAT due in them first, then anything
 * still held unallocated. A retry posts nothing again. More than was received is refused.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { MoneyRuleError } from './errors';
import { accountBalance, credit, debit, postEntry } from './ledger';
import { issueInvoice } from './invoices';
import { createFakePaymentProvider } from './provider';
import { refundedOnJob } from '@handy-os/desk';
import { refundCustomer } from './refund';
import { newJob, pay, REPAIR_LINES, TEST, useVat } from './test-support';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const first = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const at = new Date('2026-10-07T12:00:00Z');

const received = async (scope: BusinessScope, jobId: string) =>
  (await accountBalance(scope, 'sales', { jobId })) +
  (await accountBalance(scope, 'vat_control', { jobId })) +
  (await accountBalance(scope, 'unallocated_receipts', { jobId }));

describe('a customer refund', () => {
  it('reverses the VAT due in proportion, and the rest exactly when the refund exhausts what was paid', async () => {
    const jobId = await first(async (scope) => {
      await useVat(scope, 'standard');
      const id = await newJob(scope, seeded.first);
      const invoice = await issueInvoice(scope, {
        jobId: id,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      await pay(scope, invoice.invoiceId, invoice.totalGrossPence, at);
      return id;
    });
    const paid = await first((scope) => received(scope, jobId));
    const half = Math.floor(paid / 2);
    const vatBefore = await first((scope) => accountBalance(scope, 'vat_control', { jobId }));
    await first((scope) =>
      refundCustomer(scope, { jobId, amountPence: half, by: TEST, at, idempotencyKey: `half:${jobId}` }),
    );
    const vatAfterHalf = await first((scope) => accountBalance(scope, 'vat_control', { jobId }));
    expect(vatAfterHalf).toBeLessThan(vatBefore);
    expect(vatAfterHalf).toBeGreaterThan(0);
    expect(await first((scope) => received(scope, jobId))).toBe(paid - half);

    const again = await first((scope) =>
      refundCustomer(scope, { jobId, amountPence: half, by: TEST, at, idempotencyKey: `half:${jobId}` }),
    );
    expect(again.recorded).toBe(false);
    expect(await first((scope) => received(scope, jobId))).toBe(paid - half);

    expect(await first((scope) => refundedOnJob(scope, jobId))).toBe(half);

    const left = paid - half;
    await first((scope) =>
      refundCustomer(scope, { jobId, amountPence: left, by: TEST, at, idempotencyKey: `rest:${jobId}` }),
    );
    expect(await first((scope) => refundedOnJob(scope, jobId))).toBe(paid);
    expect(await first((scope) => accountBalance(scope, 'vat_control', { jobId }))).toBe(0);
    expect(await first((scope) => accountBalance(scope, 'sales', { jobId }))).toBe(0);
    expect(await first((scope) => received(scope, jobId))).toBe(0);
    await expect(
      first((scope) =>
        refundCustomer(scope, { jobId, amountPence: 1, by: TEST, at, idempotencyKey: `over:${jobId}` }),
      ),
    ).rejects.toBeInstanceOf(MoneyRuleError);
  });

  it('takes income before unallocated receipts', async () => {
    const jobId = await first(async (scope) => {
      const id = await newJob(scope, seeded.first);
      const invoice = await issueInvoice(scope, {
        jobId: id,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, at);
      await postEntry(scope, {
        kind: 'unallocated_receipt',
        jobId: id,
        occurredAt: at,
        postings: [debit('provider_clearing', 2_000), credit('unallocated_receipts', 2_000)],
        by: TEST,
        idempotencyKey: `unallocated:${id}`,
      });
      return id;
    });
    const salesBefore = await first((scope) => received(scope, jobId));
    const unallocated = await first((scope) => accountBalance(scope, 'unallocated_receipts', { jobId }));
    expect(unallocated).toBe(2_000);
    const income = salesBefore - unallocated;
    await first((scope) =>
      refundCustomer(scope, {
        jobId,
        amountPence: income,
        by: TEST,
        at,
        idempotencyKey: `income:${jobId}`,
      }),
    );
    expect(await first((scope) => accountBalance(scope, 'unallocated_receipts', { jobId }))).toBe(2_000);
    expect(await first((scope) => accountBalance(scope, 'sales', { jobId }))).toBe(0);
    expect(await first((scope) => accountBalance(scope, 'vat_control', { jobId }))).toBe(0);
    await first((scope) =>
      refundCustomer(scope, {
        jobId,
        amountPence: 2_000,
        by: TEST,
        at,
        idempotencyKey: `held:${jobId}`,
      }),
    );
    expect(await first((scope) => received(scope, jobId))).toBe(0);
  });
});

describe('the fake provider’s refund', () => {
  it('answers a retry with the first refund, and a refusal carries its reason', async () => {
    const provider = createFakePaymentProvider({ now: () => at });
    const request = { idempotencyKey: 'r1', amountPence: 1_000, currency: 'GBP' as const, jobId: 'job' };
    const sent = await provider.refundPayment(request);
    expect(sent).toMatchObject({ status: 'succeeded', amountPence: 1_000, failure: null, succeededAt: at });
    expect(await provider.refundPayment(request)).toEqual(sent);
    provider.failRefunds('insufficient_funds');
    expect(await provider.refundPayment(request)).toEqual(sent);
    expect(await provider.refundPayment({ ...request, idempotencyKey: 'r2' })).toMatchObject({
      status: 'failed',
      failure: 'insufficient_funds',
      succeededAt: null,
    });
  });
});
