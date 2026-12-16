/**
 * The accountant's figures, worked from the ledger and nothing else: a VAT return for a quarter,
 * and a bookkeeping export for any period. Code works both out; no model does, and nothing is filed
 * with HMRC. A person checks the figures before filing.
 *
 * A date is decided on in London, as a tax point is: the entry's tax point where it has one (a
 * customer's payment, a refund), otherwise the UK date the money moved (what a handyman's payout
 * reclaims). The ledger already holds the VAT owed under the scheme in force when each payment was
 * taken (the lines' own VAT on standard accounting, the flat percentage of the whole payment on the
 * Flat Rate Scheme), so the return adds up what was posted and never works a rate again.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import type { LedgerAccount, LedgerEntryKind } from '@handy-os/contracts';
import { and, eq, gte, lte, or } from 'drizzle-orm';
import { addMonths, isoDate, ukDate } from './dates';
import { loadVatAccounting } from './settings';

const { ledgerEntries, ledgerPostings } = schema;

interface DatedEntry {
  id: string;
  kind: LedgerEntryKind;
  jobId: string | null;
  /** The tax point, or the UK date the money moved when the entry has none. */
  date: string;
  hasTaxPoint: boolean;
  /** Per account: debits less credits, in pence. */
  net: Partial<Record<LedgerAccount, number>>;
}

const DAY_MS = 86_400_000;
const dayBefore = (date: string) =>
  new Date(Date.parse(`${date}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);

/** Every entry dated inside `from`..`to` (UK dates, both included), with its postings netted by account. */
async function entriesBetween(scope: BusinessScope, from: string, to: string): Promise<DatedEntry[]> {
  // The instants are widened by two days so a London date is never cut off by the zone; the exact
  // test is made below on the UK date.
  const wideFrom = new Date(Date.parse(`${from}T00:00:00Z`) - 2 * DAY_MS);
  const wideTo = new Date(Date.parse(`${to}T00:00:00Z`) + 3 * DAY_MS);
  const rows = await scope.tx
    .select({
      entryId: ledgerEntries.id,
      kind: ledgerEntries.kind,
      jobId: ledgerEntries.jobId,
      occurredAt: ledgerEntries.occurredAt,
      taxPoint: ledgerEntries.taxPoint,
      account: ledgerPostings.account,
      direction: ledgerPostings.direction,
      amountPence: ledgerPostings.amountPence,
    })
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
        or(
          and(gte(ledgerEntries.taxPoint, from), lte(ledgerEntries.taxPoint, to)),
          and(gte(ledgerEntries.occurredAt, wideFrom), lte(ledgerEntries.occurredAt, wideTo)),
        ),
      ),
    );
  const byEntry = new Map<string, DatedEntry>();
  for (const row of rows) {
    const date = row.taxPoint ?? ukDate(row.occurredAt);
    if (date < from || date > to) continue;
    let entry = byEntry.get(row.entryId);
    if (!entry) {
      entry = {
        id: row.entryId,
        kind: row.kind,
        jobId: row.jobId,
        date,
        hasTaxPoint: row.taxPoint !== null,
        net: {},
      };
      byEntry.set(row.entryId, entry);
    }
    const signed = row.direction === 'debit' ? row.amountPence : -row.amountPence;
    entry.net[row.account] = (entry.net[row.account] ?? 0) + signed;
  }
  return [...byEntry.values()].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

const net = (entry: DatedEntry, account: LedgerAccount) => entry.net[account] ?? 0;
const cash = (entry: DatedEntry) => net(entry, 'provider_clearing') + net(entry, 'bank');
const isPayoutAccrual = (kind: LedgerEntryKind) =>
  kind === 'contractor_payout_due' || kind === 'contractor_payout_reversed';

// ---------------------------------------------------------------- the VAT return

export const VAT_RETURN_ADVISER_NOTE =
  'These figures come from the ledger and are not filed with HMRC. An adviser checks them before anything is filed.';

export interface VatReturnBoxes {
  /** Box 1: VAT due on sales, net of VAT given back on refunds. */
  vatDueOnSalesPence: number;
  /** Box 4: VAT reclaimed on what handymen charged. Nothing under the Flat Rate Scheme. */
  vatReclaimedPence: number;
  /** Box 5: box 1 less box 4. Negative is a repayment from HMRC. */
  netVatPence: number;
  /** Box 6: sales excluding VAT on standard accounting; everything received, VAT included, on the Flat Rate Scheme. */
  salesPence: number;
  /** Box 7: purchases excluding VAT. Not asked for under the Flat Rate Scheme. */
  purchasesPence: number;
}

export interface VatReturn {
  scheme: 'not_registered' | 'standard' | 'flat_rate';
  flatRateBps: number | null;
  /** The quarter's first and last day, UK dates. */
  periodStart: string;
  periodEnd: string;
  boxes: VatReturnBoxes;
  adviserNote: string;
  /** The same boxes as comma-separated text, with a header. */
  csv: string;
}

/** The last day of the quarter that begins on `periodStart`: the day before three months on. */
export function vatQuarterEnd(periodStart: string): string {
  isoDate(periodStart);
  if (!periodStart.endsWith('-01')) throw new RangeError('a VAT quarter starts on the first of a month');
  return dayBefore(addMonths(periodStart, 3));
}

/**
 * The return's figures for the quarter that begins on `periodStart` (the first of a month: a
 * business's quarters follow its own VAT stagger). Under the business record's scheme: standard
 * accounting, the Flat Rate Scheme at its percentage, or nothing owed while not registered.
 */
export async function vatReturnFor(scope: BusinessScope, periodStart: string): Promise<VatReturn> {
  const periodEnd = vatQuarterEnd(periodStart);
  const accounting = await loadVatAccounting(scope);
  const flatRateBps = accounting.scheme === 'flat_rate' ? accounting.flatRateBps : null;
  const zero: VatReturnBoxes = {
    vatDueOnSalesPence: 0,
    vatReclaimedPence: 0,
    netVatPence: 0,
    salesPence: 0,
    purchasesPence: 0,
  };
  let boxes = zero;
  if (accounting.scheme !== 'not_registered') {
    const entries = await entriesBetween(scope, periodStart, periodEnd);
    let vatDue = 0;
    let received = 0;
    let reclaimed = 0;
    let purchases = 0;
    for (const entry of entries) {
      if (entry.hasTaxPoint) {
        vatDue -= net(entry, 'vat_control');
        // Money in or out through the provider or bank; a refund paid out of an unallocated receipt
        // was never a sale, so it comes off too.
        received += cash(entry) + net(entry, 'unallocated_receipts');
      } else if (isPayoutAccrual(entry.kind)) {
        reclaimed += net(entry, 'vat_control');
        purchases += net(entry, 'subcontract_labour') + net(entry, 'materials');
      }
    }
    if (accounting.scheme === 'flat_rate') {
      reclaimed = 0;
      purchases = 0;
    }
    boxes = {
      vatDueOnSalesPence: vatDue,
      vatReclaimedPence: reclaimed,
      netVatPence: vatDue - reclaimed,
      salesPence: accounting.scheme === 'flat_rate' ? received : received - vatDue,
      purchasesPence: purchases,
    };
  }
  const lines: [string, number][] = [
    ['Box 1 VAT due on sales', boxes.vatDueOnSalesPence],
    ['Box 4 VAT reclaimed on purchases', boxes.vatReclaimedPence],
    ['Box 5 Net VAT to pay (negative is repaid)', boxes.netVatPence],
    ['Box 6 Total value of sales', boxes.salesPence],
    ['Box 7 Total value of purchases', boxes.purchasesPence],
  ];
  const csv = csvOf([
    ['Period start', 'Period end', 'Scheme', 'Box', 'Pounds'],
    ...lines.map(([box, pence]) => [periodStart, periodEnd, accounting.scheme, box, pounds(pence)]),
  ]);
  return {
    scheme: accounting.scheme,
    flatRateBps,
    periodStart,
    periodEnd,
    boxes,
    adviserNote: VAT_RETURN_ADVISER_NOTE,
    csv,
  };
}

// ---------------------------------------------------------------- the bookkeeping export

export const BOOKKEEPING_ROW_TYPES = [
  'Sale',
  'Refund',
  'Payout',
  'CIS deduction',
  'Fee',
  'VAT reclaimed',
] as const;
export type BookkeepingRowType = (typeof BOOKKEEPING_ROW_TYPES)[number];

export interface BookkeepingRow {
  date: string;
  type: BookkeepingRowType;
  /** The job the money is for, or the ledger entry when it belongs to none. */
  reference: string;
  /** Signed cash movement: money in is positive, money out negative. A CIS deduction is the amount withheld. */
  amountPence: number;
  /** The VAT inside the amount, owed (positive) or given back (negative); VAT reclaimed is a positive reclaim. */
  vatPence: number;
}

export interface BookkeepingExport {
  periodStart: string;
  periodEnd: string;
  rows: BookkeepingRow[];
  adviserNote: string;
  csv: string;
}

/**
 * Sales, refunds, payouts, CIS deductions, fees and VAT between two UK dates, both included, as
 * rows an accountant can import. Money in is positive and money out negative; the VAT column is
 * the VAT owed to HMRC inside a sale or given back on a refund, and a payout's reclaimed VAT is its
 * own row. Under the Flat Rate Scheme the VAT owed is the flat percentage of the payment.
 */
export async function bookkeepingExportFor(
  scope: BusinessScope,
  periodStart: string,
  periodEnd: string,
): Promise<BookkeepingExport> {
  isoDate(periodStart);
  isoDate(periodEnd);
  if (periodEnd < periodStart) throw new RangeError('a period ends on or after the day it starts');
  const entries = await entriesBetween(scope, periodStart, periodEnd);
  const rows: BookkeepingRow[] = [];
  for (const entry of entries) {
    const reference = entry.jobId ?? entry.id;
    const push = (type: BookkeepingRowType, amountPence: number, vatPence: number) => {
      if (amountPence !== 0 || vatPence !== 0)
        rows.push({ date: entry.date, type, reference, amountPence, vatPence });
    };
    if (entry.hasTaxPoint) {
      const movement = cash(entry);
      push(movement >= 0 ? 'Sale' : 'Refund', movement, -net(entry, 'vat_control'));
    }
    if (entry.kind === 'contractor_payout_paid' || entry.kind === 'contractor_payout_reversed') {
      const movement = cash(entry);
      // A reversal mirrors the due entry as well as the paid one; only its cash belongs on this row.
      push('Payout', movement, 0);
    }
    if (isPayoutAccrual(entry.kind)) {
      push('CIS deduction', -net(entry, 'cis_control'), 0);
      push('VAT reclaimed', 0, net(entry, 'vat_control'));
    }
    const fees = net(entry, 'payment_fees');
    if (fees !== 0) push('Fee', -fees, 0);
  }
  const csv = csvOf([
    ['Date', 'Type', 'Reference', 'Amount', 'VAT'],
    ...rows.map((r) => [r.date, r.type, r.reference, pounds(r.amountPence), pounds(r.vatPence)]),
  ]);
  return { periodStart, periodEnd, rows, adviserNote: VAT_RETURN_ADVISER_NOTE, csv };
}

// ---------------------------------------------------------------- text

/** Whole pence as pounds with two places, signed: `-12.30`. */
export function pounds(pence: number): string {
  const sign = pence < 0 ? '-' : '';
  const abs = Math.abs(pence);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Comma-separated text: a field with a comma, quote or line break is quoted, quotes doubled. */
function csvOf(rows: readonly (readonly string[])[]): string {
  const field = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
  return `${rows.map((row) => row.map(field).join(',')).join('\r\n')}\r\n`;
}
