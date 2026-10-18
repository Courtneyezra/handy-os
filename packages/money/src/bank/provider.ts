import { BANK_PAYOUT_PROVIDERS, type BankPayoutProvider } from '@handy-os/contracts';
import type { ProviderStatus, TransferRequest } from '../provider';

/**
 * The bank side of the `sendPayout` seam (TECHNICAL-DECISIONS 17: a weekly run through a bank API,
 * Stripe Connect rejected). The card provider takes the customer's money in; a bank provider sends
 * the handyman his payout out of the business's own account. The weekly run speaks only to this
 * interface, so which bank it is (PRD open question: Revolut Business, Wise or Modulr) is
 * configuration, and the recorded fake plays any of them in a test.
 *
 * A bank provider moves no money in the books. What it reports is recorded through `markPayoutPaid`
 * and `markPayoutFailed`, which post to the one ledger.
 */
export interface BankTransfer {
  /** The bank's own reference for the transfer. */
  reference: string;
  status: ProviderStatus;
  amountPence: number;
  /** The bank's word for a refusal (`insufficient_funds`). Null unless it failed. */
  failure: string | null;
  succeededAt: Date | null;
}

export interface PayoutProvider {
  readonly name: BankPayoutProvider;
  /** Send a handyman his payout. A retry with the same idempotency key is answered with the first transfer. */
  sendPayout(request: TransferRequest): Promise<BankTransfer>;
  getPayout(reference: string): Promise<BankTransfer | null>;
}

/** The environment variable that names the bank, and the one that holds its key. Neither is read anywhere but here. */
export const BANK_PAYOUT_PROVIDER_ENV = 'BANK_PAYOUT_PROVIDER';
export const BANK_PAYOUT_API_KEY_ENV = 'BANK_PAYOUT_API_KEY';

export const isBankPayoutProvider = (value: unknown): value is BankPayoutProvider =>
  typeof value === 'string' && (BANK_PAYOUT_PROVIDERS as readonly string[]).includes(value);

/**
 * The live client for a bank is not built in this release: production payouts and the bank's
 * onboarding are outside it, and the provider is not yet chosen. A configured provider therefore
 * refuses to move money rather than pretend to, and says so.
 */
export class BankAdapterNotBuiltError extends Error {
  constructor(readonly provider: BankPayoutProvider) {
    super(`the ${provider} payout client is not built in this release; refusing to move money`);
    this.name = 'BankAdapterNotBuiltError';
  }
}

/**
 * The provider the live worker holds for a configured bank. It satisfies the seam and refuses every
 * transfer, so a weekly run against it sends nothing, marks nothing paid, and raises nothing false.
 */
export function createBankPayoutProvider(options: {
  provider: BankPayoutProvider;
  apiKey: string;
}): PayoutProvider {
  if (!isBankPayoutProvider(options.provider))
    throw new RangeError(`${JSON.stringify(options.provider)} is not a bank payout provider`);
  if (!options.apiKey.trim()) throw new RangeError(`the ${options.provider} client needs its API key`);
  const refuse = (): Promise<never> => Promise.reject(new BankAdapterNotBuiltError(options.provider));
  return { name: options.provider, sendPayout: refuse, getPayout: refuse };
}

/**
 * Read the bank configuration from the environment. Null when no bank is configured: the weekly run
 * sends no transfers; statement issuance continues for payments Ben records by hand. A named bank
 * without its key is refused at boot like any other missing variable.
 */
export function bankPayoutProviderFromEnv(env: Record<string, string | undefined>): PayoutProvider | null {
  const name = env[BANK_PAYOUT_PROVIDER_ENV]?.trim();
  if (!name) return null;
  if (!isBankPayoutProvider(name))
    throw new RangeError(`${BANK_PAYOUT_PROVIDER_ENV} must be one of ${BANK_PAYOUT_PROVIDERS.join(', ')}`);
  const apiKey = env[BANK_PAYOUT_API_KEY_ENV]?.trim() ?? '';
  if (!apiKey)
    throw new RangeError(`${BANK_PAYOUT_API_KEY_ENV} is required when ${BANK_PAYOUT_PROVIDER_ENV} is set`);
  return createBankPayoutProvider({ provider: name, apiKey });
}
