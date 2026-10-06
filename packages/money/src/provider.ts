import { pence } from './pence';

/**
 * The payment provider seam. The business is the merchant: it takes the customer's whole payment and
 * later sends the handyman his payout. Stripe is the intended provider, behind this interface.
 *
 * Nothing here is a live integration: no provider's library is adopted, no key is read and no
 * network call is made. The only implementation is the fake below. An adapter moves no money in the
 * books either: what it reports is recorded through `recordCustomerPayment` and `markPayoutPaid`,
 * which post to the one ledger.
 */

export const PROVIDER_STATUSES = ['pending', 'succeeded', 'failed'] as const;
export type ProviderStatus = (typeof PROVIDER_STATUSES)[number];

export interface PaymentRequest {
  /** The same for a retry of the same request: the provider answers with the first one. */
  idempotencyKey: string;
  amountPence: number;
  currency: 'GBP';
  invoiceId: string;
  jobId: string;
}

export interface ProviderPayment {
  /** The provider's own reference: what a payment is recorded under. */
  reference: string;
  status: ProviderStatus;
  amountPence: number;
  /** Where the customer goes to pay. */
  payUrl: string;
  /** When the money arrived, once it has. */
  succeededAt: Date | null;
}

export interface TransferRequest {
  idempotencyKey: string;
  amountPence: number;
  currency: 'GBP';
  payoutId: string;
  /** The handyman, as the provider knows him. */
  recipient: string;
}

export interface ProviderTransfer {
  reference: string;
  status: ProviderStatus;
  amountPence: number;
  succeededAt: Date | null;
}

export interface PaymentProvider {
  /** The provider's name, recorded on every payment and payout it carries. */
  readonly name: string;
  /** Ask a customer for a payment. Nothing has been paid until its status is `succeeded`. */
  requestPayment(request: PaymentRequest): Promise<ProviderPayment>;
  getPayment(reference: string): Promise<ProviderPayment | null>;
  /** Send a handyman his payout. */
  sendPayout(request: TransferRequest): Promise<ProviderTransfer>;
  getPayout(reference: string): Promise<ProviderTransfer | null>;
}

/** The fake provider, with the controls a test uses to play the customer and the bank. */
export interface FakePaymentProvider extends PaymentProvider {
  /** The customer pays. */
  settlePayment(reference: string, at: Date): ProviderPayment;
  /** The customer's payment fails. */
  failPayment(reference: string): ProviderPayment;
  /** Make the next payouts fail, as a provider with no balance would. */
  failPayouts(fail: boolean): void;
}

/**
 * A payment provider that exists only in memory. It keeps the rules a real one keeps (whole pence, a
 * retried request answered with the first, a payout that succeeds or fails) and touches nothing
 * outside the process.
 */
export function createFakePaymentProvider(options: { now?: () => Date } = {}): FakePaymentProvider {
  const now = options.now ?? (() => new Date());
  const payments = new Map<string, ProviderPayment>();
  const transfers = new Map<string, ProviderTransfer>();
  const byKey = new Map<string, string>();
  let sequence = 0;
  let payoutsFail = false;

  const amount = (value: number) => {
    if (pence(value, 'a provider amount') === 0) throw new RangeError('a provider moves more than nothing');
    return value;
  };
  const known = (reference: string): ProviderPayment => {
    const payment = payments.get(reference);
    if (!payment) throw new Error(`the fake provider has no payment ${reference}`);
    return payment;
  };
  const update = (reference: string, change: Partial<ProviderPayment>): ProviderPayment => {
    const current = known(reference);
    if (current.status !== 'pending') throw new Error(`payment ${reference} is already ${current.status}`);
    const next = { ...current, ...change };
    payments.set(reference, next);
    return { ...next };
  };

  return {
    name: 'fake',
    async requestPayment(request) {
      const seen = byKey.get(`payment:${request.idempotencyKey}`);
      if (seen) return { ...known(seen) };
      const reference = `fake_pay_${++sequence}`;
      const payment: ProviderPayment = {
        reference,
        status: 'pending',
        amountPence: amount(request.amountPence),
        payUrl: `https://pay.example.invalid/${reference}`,
        succeededAt: null,
      };
      payments.set(reference, payment);
      byKey.set(`payment:${request.idempotencyKey}`, reference);
      return { ...payment };
    },
    async getPayment(reference) {
      const payment = payments.get(reference);
      return payment ? { ...payment } : null;
    },
    async sendPayout(request) {
      const seen = byKey.get(`payout:${request.idempotencyKey}`);
      if (seen) return { ...transfers.get(seen)! };
      const reference = `fake_po_${++sequence}`;
      const transfer: ProviderTransfer = {
        reference,
        status: payoutsFail ? 'failed' : 'succeeded',
        amountPence: amount(request.amountPence),
        succeededAt: payoutsFail ? null : now(),
      };
      transfers.set(reference, transfer);
      byKey.set(`payout:${request.idempotencyKey}`, reference);
      return { ...transfer };
    },
    async getPayout(reference) {
      const transfer = transfers.get(reference);
      return transfer ? { ...transfer } : null;
    },
    settlePayment: (reference, at) => update(reference, { status: 'succeeded', succeededAt: at }),
    failPayment: (reference) => update(reference, { status: 'failed' }),
    failPayouts(fail) {
      payoutsFail = fail;
    },
  };
}
