import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { refuseProductionHost, type BankPayoutProvider } from '@handy-os/contracts';
import { z } from 'zod';
import { pence } from '../pence';
import type { TransferRequest } from '../provider';
import { isBankPayoutProvider, type BankTransfer, type PayoutProvider } from './provider';

/**
 * The recorded bank API. A recording is what a bank answered to a sequence of transfers, kept as
 * data: the counterparty, the amount, the bank's reference and whether it went. The fake plays
 * the recording back in order, matching each request to the next entry for the same counterparty
 * and amount, and keeps every request it was asked, so a test can read what would have reached
 * the bank. It touches nothing outside the process and refuses to exist on the production host.
 *
 * Proved by: the V1 journeys weekly-payout-run-reconciles-to-ledger and deduction-statement-issued.
 */
export const RecordedTransfer = z.strictObject({
  /** The counterparty the bank was asked to pay. Absent, the entry answers any recipient. */
  recipient: z.string().min(1).optional(),
  /** Absent, the entry answers any amount, and the transfer is for what was asked. */
  amountPence: z.number().int().positive().optional(),
  reference: z.string().min(1),
  status: z.enum(['succeeded', 'failed', 'pending']),
  failure: z
    .string()
    .regex(/^[a-z][a-z0-9_]*$/)
    .nullable()
    .default(null),
});
export type RecordedTransfer = z.infer<typeof RecordedTransfer>;

export const BankRecording = z.strictObject({
  about: z.string().optional(),
  provider: z.enum(['revolut', 'wise', 'modulr']),
  transfers: z.array(RecordedTransfer),
});
/** A recording as written: `failure` may be left out of an entry that did not fail. */
export type BankRecording = z.input<typeof BankRecording>;

export const BANK_RECORDINGS_DIR = fileURLToPath(new URL('./recordings/', import.meta.url));

/** Read a recording from `bank/recordings/<name>.json`, refusing one that is not a recording. */
export function readBankRecording(name: string): BankRecording {
  const file = path.join(BANK_RECORDINGS_DIR, `${name}.json`);
  return BankRecording.parse(JSON.parse(readFileSync(file, 'utf8')));
}

export interface RecordedBankProvider extends PayoutProvider {
  /** Every transfer the run asked for, in order. */
  readonly requests: readonly TransferRequest[];
  /** Entries of the recording not yet played. */
  remaining(): number;
}

export function createRecordedBankProvider(
  recording: BankRecording,
  options: { now?: () => Date } = {},
): RecordedBankProvider {
  refuseProductionHost('the recorded bank provider');
  const now = options.now ?? (() => new Date());
  const script = BankRecording.parse(recording);
  if (!isBankPayoutProvider(script.provider))
    throw new RangeError(`${script.provider} is not a bank payout provider`);
  const name: BankPayoutProvider = script.provider;
  const unplayed = [...script.transfers];
  const byKey = new Map<string, BankTransfer>();
  const transfers = new Map<string, BankTransfer>();
  const requests: TransferRequest[] = [];

  return {
    name,
    requests,
    remaining: () => unplayed.length,
    async sendPayout(request) {
      const seen = byKey.get(request.idempotencyKey);
      if (seen) return { ...seen };
      if (pence(request.amountPence, 'a bank transfer') === 0)
        throw new RangeError('a bank moves more than nothing');
      requests.push({ ...request });
      const index = unplayed.findIndex(
        (entry) =>
          (entry.recipient === undefined || entry.recipient === request.recipient) &&
          (entry.amountPence === undefined || entry.amountPence === request.amountPence),
      );
      if (index < 0)
        throw new Error(
          `the recording has no answer for a transfer of ${request.amountPence}p to ${request.recipient}`,
        );
      const [entry] = unplayed.splice(index, 1);
      const transfer: BankTransfer = {
        reference: entry!.reference,
        status: entry!.status,
        amountPence: entry!.amountPence ?? request.amountPence,
        failure: entry!.status === 'failed' ? (entry!.failure ?? 'refused') : null,
        succeededAt: entry!.status === 'succeeded' ? now() : null,
      };
      byKey.set(request.idempotencyKey, transfer);
      transfers.set(transfer.reference, transfer);
      return { ...transfer };
    },
    async getPayout(reference) {
      const transfer = transfers.get(reference);
      return transfer ? { ...transfer } : null;
    },
  };
}
