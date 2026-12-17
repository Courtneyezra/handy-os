import { randomUUID } from 'node:crypto';
import {
  LEDGER_ACCOUNT_TYPE,
  LEDGER_ACCOUNTS,
  LEDGER_ENTRY_KINDS,
  isUuid,
  type Actor,
  type LedgerAccount,
  type LedgerAccountType,
  type LedgerEntryKind,
  type PostingDirection,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, gte, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { isoDate } from './dates';

const { ledgerEntries, ledgerPostings } = schema;

/** One side of an entry. */
export interface NewPosting {
  account: LedgerAccount;
  direction: PostingDirection;
  amountPence: number;
  /** Whose money it is, on an account held per person. */
  partyId?: string;
}

export const debit = (account: LedgerAccount, amountPence: number, partyId?: string): NewPosting => ({
  account,
  direction: 'debit',
  amountPence,
  ...(partyId ? { partyId } : {}),
});
export const credit = (account: LedgerAccount, amountPence: number, partyId?: string): NewPosting => ({
  account,
  direction: 'credit',
  amountPence,
  ...(partyId ? { partyId } : {}),
});

export interface NewEntry {
  kind: LedgerEntryKind;
  /** The job the money is for. Every posting of the entry is tagged with it. */
  jobId?: string;
  occurredAt: Date;
  /** The UK date of the VAT tax point, when the entry creates one. */
  taxPoint?: string;
  postings: readonly NewPosting[];
  by: Actor;
  /** What makes this movement this movement: the same when the same movement is retried. */
  idempotencyKey: string;
}

export class InvalidEntryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidEntryError';
  }
}

/** The debits and credits of an entry differ. Money would have appeared or vanished. */
export class UnbalancedEntryError extends InvalidEntryError {
  constructor(
    readonly debitPence: number,
    readonly creditPence: number,
  ) {
    super(`the entry does not balance: debits ${debitPence} pence, credits ${creditPence} pence`);
    this.name = 'UnbalancedEntryError';
  }
}

/**
 * THE ONE LEDGER. Money moves in this system only by calling this, inside the `withBusiness`
 * transaction that records why it moved.
 *
 * An entry is two or more postings, in whole pence, whose debits equal its credits. It is written
 * once, with an event for the entry and one for each posting, and never changed: a mistake is put
 * right by a further entry. The database holds the same rules under this function (it refuses an
 * unbalanced entry at commit, and any update or delete), so they hold for code that goes round it.
 *
 * A posting of nothing is left out, so a caller can list every side of a movement and let the ones
 * that come to zero (no deduction, no VAT) fall away.
 */
export async function postEntry(scope: BusinessScope, entry: NewEntry): Promise<{ entryId: string }> {
  if (!(LEDGER_ENTRY_KINDS as readonly string[]).includes(entry.kind))
    throw new InvalidEntryError(`${JSON.stringify(entry.kind)} is not a kind of ledger entry`);
  if (entry.jobId !== undefined && !isUuid(entry.jobId))
    throw new InvalidEntryError('an entry is tagged to a job by its uuid');
  if (!(entry.occurredAt instanceof Date) || Number.isNaN(entry.occurredAt.getTime()))
    throw new InvalidEntryError('an entry needs the time the money moved');
  if (entry.taxPoint !== undefined) isoDate(entry.taxPoint);

  for (const posting of entry.postings) {
    if (!Object.hasOwn(LEDGER_ACCOUNT_TYPE, posting.account))
      throw new InvalidEntryError(`${JSON.stringify(posting.account)} is not a ledger account`);
    if (posting.direction !== 'debit' && posting.direction !== 'credit')
      throw new InvalidEntryError(
        `a posting is a debit or a credit, not ${JSON.stringify(posting.direction)}`,
      );
    if (!Number.isSafeInteger(posting.amountPence) || posting.amountPence < 0)
      throw new InvalidEntryError(
        `a posting is a whole number of pence, zero or more, not ${JSON.stringify(posting.amountPence)}`,
      );
    if (posting.partyId !== undefined && !isUuid(posting.partyId))
      throw new InvalidEntryError('a posting names a party by its uuid');
  }
  const postings = entry.postings.filter((p) => p.amountPence > 0);
  if (postings.length < 2)
    throw new InvalidEntryError(
      'an entry has at least two postings: money moves from somewhere to somewhere',
    );
  const total = (direction: PostingDirection) =>
    postings.filter((p) => p.direction === direction).reduce((sum, p) => sum + p.amountPence, 0);
  if (total('debit') !== total('credit')) throw new UnbalancedEntryError(total('debit'), total('credit'));

  const entryId = randomUUID();
  const jobId = entry.jobId ?? null;
  await scope.tx.insert(ledgerEntries).values({
    id: entryId,
    businessId: scope.businessId,
    kind: entry.kind,
    jobId,
    occurredAt: entry.occurredAt,
    taxPoint: entry.taxPoint ?? null,
    recordedBy: entry.by,
  });
  await appendEvent(scope, {
    type: 'ledger.entry_posted',
    actor: entry.by,
    subjectId: entryId,
    payload: { kind: entry.kind, postings: postings.length },
    idempotencyKey: `ledger.entry_posted:${entry.idempotencyKey}`,
    occurredAt: entry.occurredAt,
    ...(jobId ? { jobId } : {}),
  });
  for (const posting of postings) {
    const postingId = randomUUID();
    await scope.tx.insert(ledgerPostings).values({
      id: postingId,
      businessId: scope.businessId,
      entryId,
      account: posting.account,
      direction: posting.direction,
      amountPence: posting.amountPence,
      jobId,
      partyId: posting.partyId ?? null,
    });
    await appendEvent(scope, {
      type: 'ledger.posting_recorded',
      actor: entry.by,
      subjectId: postingId,
      payload: {
        entryId,
        account: posting.account,
        direction: posting.direction,
        amountPence: posting.amountPence,
      },
      idempotencyKey: `ledger.posting_recorded:${postingId}`,
      occurredAt: entry.occurredAt,
      ...(jobId ? { jobId } : {}),
      ...(posting.partyId ? { partyId: posting.partyId } : {}),
    });
  }
  return { entryId };
}

/** Whether an account grows on the debit side (what is held, what is spent) or the credit side. */
const debitNormal = (type: LedgerAccountType) => type === 'asset' || type === 'expense';

export interface BalanceFilter {
  jobId?: string;
  partyId?: string;
}

const signed = (direction: PostingDirection) =>
  sql<string>`coalesce(sum(${ledgerPostings.amountPence}) filter (where ${ledgerPostings.direction} = ${direction}), 0)`;

/**
 * What an account stands at, in pence, the way that account is read: what is held in an asset, what
 * is owed on a liability, what has been earned or spent. Narrowed to a job or a person when asked.
 */
export async function accountBalance(
  scope: BusinessScope,
  account: LedgerAccount,
  filter: BalanceFilter = {},
): Promise<number> {
  const where: SQL[] = [eq(ledgerPostings.businessId, scope.businessId), eq(ledgerPostings.account, account)];
  if (filter.jobId) where.push(eq(ledgerPostings.jobId, filter.jobId));
  if (filter.partyId) where.push(eq(ledgerPostings.partyId, filter.partyId));
  const [row] = await scope.tx
    .select({ debits: signed('debit'), credits: signed('credit') })
    .from(ledgerPostings)
    .where(and(...where));
  const debits = Number(row?.debits ?? 0);
  const credits = Number(row?.credits ?? 0);
  return debitNormal(LEDGER_ACCOUNT_TYPE[account]) ? debits - credits : credits - debits;
}

/** The kinds of entry by which a customer's money arrives. */
const RECEIPT_KINDS: readonly LedgerEntryKind[] = ['customer_payment', 'unallocated_receipt', 'plan_fee'];

/**
 * What customers paid in from `start` up to, but not at, `end`, in pence: the money that reached the
 * payment provider or the bank on a payment, on a receipt that paid for nothing, or on a landlord's
 * monthly fee. Refunds are not taken off: this is money in, not money kept.
 */
export async function paidInPence(scope: BusinessScope, window: { start: Date; end: Date }): Promise<number> {
  const [row] = await scope.tx
    .select({ pence: signed('debit') })
    .from(ledgerPostings)
    .innerJoin(
      ledgerEntries,
      and(
        eq(ledgerEntries.businessId, ledgerPostings.businessId),
        eq(ledgerEntries.id, ledgerPostings.entryId),
      ),
    )
    .where(
      and(
        eq(ledgerPostings.businessId, scope.businessId),
        inArray(ledgerPostings.account, ['provider_clearing', 'bank']),
        inArray(ledgerEntries.kind, [...RECEIPT_KINDS]),
        gte(ledgerEntries.occurredAt, window.start),
        lt(ledgerEntries.occurredAt, window.end),
      ),
    );
  return Number(row?.pence ?? 0);
}

export interface TrialBalanceRow {
  account: LedgerAccount;
  type: LedgerAccountType;
  debitPence: number;
  creditPence: number;
  /** The account's balance, read the way that kind of account is read. */
  balancePence: number;
}

/** Every account with what has been posted to each side. The two columns always add up to the same. */
export async function trialBalance(
  scope: BusinessScope,
  filter: Pick<BalanceFilter, 'jobId'> = {},
): Promise<TrialBalanceRow[]> {
  const where: SQL[] = [eq(ledgerPostings.businessId, scope.businessId)];
  if (filter.jobId) where.push(eq(ledgerPostings.jobId, filter.jobId));
  const rows = await scope.tx
    .select({ account: ledgerPostings.account, debits: signed('debit'), credits: signed('credit') })
    .from(ledgerPostings)
    .where(and(...where))
    .groupBy(ledgerPostings.account);
  const posted = new Map(rows.map((r) => [r.account, r]));
  return LEDGER_ACCOUNTS.map((account) => {
    const type = LEDGER_ACCOUNT_TYPE[account];
    const debitPence = Number(posted.get(account)?.debits ?? 0);
    const creditPence = Number(posted.get(account)?.credits ?? 0);
    const balancePence = debitNormal(type) ? debitPence - creditPence : creditPence - debitPence;
    return { account, type, debitPence, creditPence, balancePence };
  });
}
