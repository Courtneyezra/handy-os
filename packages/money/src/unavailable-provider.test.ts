import { describe, expect, it } from 'vitest';
import { createUnavailablePaymentProvider } from './provider';

describe('the unavailable payment provider', () => {
  const payments = createUnavailablePaymentProvider();

  it('is named stripe and refuses to move money', async () => {
    expect(payments.name).toBe('stripe');
    expect(payments.minSessionMinutes).toBe(30);
    await expect(
      payments.requestPayment({
        idempotencyKey: 'pay-1',
        amountPence: 100,
        currency: 'GBP',
        jobId: '018f6c2e-7b4a-7c3d-8e1f-9a0b1c2d3e4f',
      }),
    ).rejects.toThrow(/refusing to move money/);
    await expect(payments.cancelPayment('pi_example')).rejects.toThrow(/refusing to move money/);
    await expect(
      payments.refundPayment({
        idempotencyKey: 'refund-1',
        amountPence: 100,
        currency: 'GBP',
        jobId: '018f6c2e-7b4a-7c3d-8e1f-9a0b1c2d3e4f',
      }),
    ).rejects.toThrow(/refusing to move money/);
    await expect(
      payments.sendPayout({
        idempotencyKey: 'payout-1',
        amountPence: 100,
        currency: 'GBP',
        payoutId: '018f6c2e-7b4a-7c3d-8e1f-9a0b1c2d3e4f',
        recipient: 'acct_example',
      }),
    ).rejects.toThrow(/refusing to move money/);
  });

  it('reads no webhook as a payment', () => {
    expect(
      payments.readWebhook({ rawBody: '{}', signature: 't=1,v1=ab', secret: 'whsec_stripe' }),
    ).toBeNull();
  });
});
