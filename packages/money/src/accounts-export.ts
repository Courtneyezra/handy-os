/**
 * The accountant's figures, worked from the ledger and the payment and payout rows it points at: a VAT return for a quarter,
 * and a bookkeeping export for any period. Code works both out; no model does, and nothing is filed
 * with HMRC. A person checks the figures before filing.
 *
 * A date is decided on in London, as a tax point is: the entry's tax point where it has one (a
 * customer's payment, a refund), otherwise the UK date the money moved (what a handyman's payout
 * reclaims). The ledger already holds the VAT owed under the scheme in force when each payment was
 * taken (the lines' own VAT on standard accounting, the flat percentage of the whole payment on the
 * Flat Rate Scheme), so the return adds up what was posted and never works a rate again. The scheme
 * of a payment is the one recorded on it, never today's setting, so a quarter taxed before a change
 * still reads as it was taxed.
 */
import { readSettingHistory, schema, type BusinessScope } from '@handy-os/db';
import type { LedgerAccount, LedgerEntryKind, VatScheme } from '@handy-os/contracts';
import { and, eq, gte, inArray, lte, or } from 'drizzle-orm';
import { addMonths, isoDate, ukDate } from './dates';
import { payoutReversalEntryKey } from './payout-reversal';
import { loadVatAccounting } from './settings';

const { events, landlordCharges, ledgerEntries, ledgerPostings, payments, payouts } = schema;

interface DatedEntry {
  id: string;
  kind: LedgerEntryKind;
  jobId: string | null;
  /** The tax point, or the UK date the money moved when the entry has none. */
  date: string;
  hasTaxPoint: boolean;
  /** Per account: debits less credits, in pence. */
  net: Partial<Record<LedgerAccount, number>>;
  /** The payment this entry recorded: the scheme and the VAT charged on the invoice at that time. */
  payment: { scheme: VatScheme; vatChargedPence: number } | null;
  /** The scheme the job was last taken under, for an entry (a refund) that records no payment. */
  jobScheme: VatScheme | null;
  /** Whether every payment of the job before this entry was taken under that one scheme. */
  jobSchemeAgreed: boolean;
  /** The scheme this entry was taxed under, from its payment, its job's payments or the dated history; null when unprovable. */
  scheme: VatScheme | null;
  /** For a payout entry: the scheme at the original purchase (also for its reversal). */
  purchaseScheme: VatScheme | null;
  /** The instant of the original purchase: the payout's own approval, also for its reversal. */
  purchaseAt: number;
  /** For a landlord plan refund: the receipt it gives back, whose scheme it follows. */
  originalAt: number | null;
  /** When the ledger recorded that receipt. */
  originalRecordedAt: number | null;
  /** Construction reverse-charge VAT this payout entry accounts for: negative when it is undone. */
  reverseChargePence: number;
  /** CIS actually withheld when this entry paid a payout (negative on a reversal), as the monthly return counts it. */
  cisWithheldPence: number;
  /** The instant the money moved. */
  at: number;
  /** The instant the ledger recorded it: later than `at` when a provider's payment is settled afterwards. */
  recordedAt: number;
  /** Whether the records establish the scheme this sale or refund was taxed under (its payment, its job's single scheme, or unchanged dated history). */
  schemeProved: boolean;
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
      createdAt: ledgerEntries.createdAt,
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
        payment: null,
        jobScheme: null,
        jobSchemeAgreed: false,
        scheme: null,
        purchaseScheme: null,
        purchaseAt: row.occurredAt.getTime(),
        originalAt: null,
        originalRecordedAt: null,
        reverseChargePence: 0,
        cisWithheldPence: 0,
        at: row.occurredAt.getTime(),
        recordedAt: row.createdAt.getTime(),
        schemeProved: false,
      };
      byEntry.set(row.entryId, entry);
    }
    const signed = row.direction === 'debit' ? row.amountPence : -row.amountPence;
    entry.net[row.account] = (entry.net[row.account] ?? 0) + signed;
  }
  const found = [...byEntry.values()];
  await attachSnapshots(scope, found);
  return found.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

/**
 * What the payment rows and payout rows recorded at the time: the scheme and VAT charged on each
 * payment, the reverse-charge VAT of each payout (which the ledger does not post, because the
 * business accounts for it on both sides of the return) and the CIS actually withheld when a payout
 * is paid. Only the rows behind the selected entries are read.
 */
async function attachSnapshots(scope: BusinessScope, found: DatedEntry[]): Promise<void> {
  await attachPayments(scope, found);
  await attachPayouts(scope, found);
  await resolveSchemes(scope, found);
}

/** The scheme of the job's latest payment up to a moment, and whether its payments up to then agree. */
type SchemeAtJob = (jobId: string | null, at: number) => { scheme: VatScheme; agreed: boolean } | null;

async function attachPayments(scope: BusinessScope, found: DatedEntry[]): Promise<void> {
  const byJob = new Map<string, { jobId: string; scheme: VatScheme; receivedAt: Date }[]>();
  // The scheme of the job's latest payment up to `at`, never a later one.
  const schemeAtJob: SchemeAtJob = (jobId, at) => {
    let latest: { scheme: VatScheme; at: number } | null = null;
    const seen = new Set<VatScheme>();
    for (const p of byJob.get(jobId ?? '') ?? []) {
      const received = p.receivedAt.getTime();
      if (received > at) continue;
      seen.add(p.scheme);
      if (received >= (latest?.at ?? -Infinity)) latest = { scheme: p.scheme, at: received };
    }
    return latest ? { scheme: latest.scheme, agreed: seen.size === 1 } : null;
  };
  const jobIds = [...new Set(found.flatMap((e) => (e.jobId ? [e.jobId] : [])))];
  if (jobIds.length) {
    const taken = await scope.tx
      .select({
        ledgerEntryId: payments.ledgerEntryId,
        jobId: payments.jobId,
        scheme: payments.vatScheme,
        vatPence: payments.vatPence,
        receivedAt: payments.receivedAt,
      })
      .from(payments)
      .where(and(eq(payments.businessId, scope.businessId), inArray(payments.jobId, jobIds)));
    const byEntry = new Map(taken.map((p) => [p.ledgerEntryId, p]));
    for (const p of taken) byJob.set(p.jobId, [...(byJob.get(p.jobId) ?? []), p]);
    for (const entry of found) {
      const own = byEntry.get(entry.id);
      if (own) entry.payment = { scheme: own.scheme, vatChargedPence: own.vatPence };
      const atJob = schemeAtJob(entry.jobId, entry.at);
      entry.jobScheme = atJob?.scheme ?? null;
      entry.jobSchemeAgreed = atJob?.agreed ?? false;
    }
  }
}

async function attachPayouts(scope: BusinessScope, found: DatedEntry[]) {
  const byId = new Map(found.map((e) => [e.id, e]));
  // A payout names no entry once it is reversed (its paid entry is cleared), so a paid or reversal entry is
  // tied to its payout by the key it was posted under.
  const keyed = found.filter(
    (e) => e.kind === 'contractor_payout_paid' || e.kind === 'contractor_payout_reversed',
  );
  const undone = keyed.length
    ? await scope.tx
        .select({ entryId: events.subjectId, key: events.idempotencyKey })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            inArray(
              events.subjectId,
              keyed.map((e) => e.id),
            ),
          ),
        )
    : [];
  const reversalPrefix = `ledger.entry_posted:${payoutReversalEntryKey('')}`;
  const paidPrefix = 'ledger.entry_posted:contractor_payout_paid:';
  const reversedBy = new Map<string, string>();
  const paidBy = new Map<string, string>();
  for (const row of undone) {
    if (row.key.startsWith(reversalPrefix)) reversedBy.set(row.key.slice(reversalPrefix.length), row.entryId);
    else if (row.key.startsWith(paidPrefix)) paidBy.set(row.key.slice(paidPrefix.length), row.entryId);
  }
  const dueIds = found.filter((e) => e.kind === 'contractor_payout_due').map((e) => e.id);
  const named = [...new Set([...reversedBy.keys(), ...paidBy.keys()])];
  const behind = [
    ...(dueIds.length ? [inArray(payouts.dueEntryId, dueIds)] : []),
    ...(named.length ? [inArray(payouts.id, named)] : []),
  ];
  if (!behind.length) return;
  const rows = await scope.tx
    .select({
      id: payouts.id,
      dueEntryId: payouts.dueEntryId,
      reverseCharge: payouts.reverseCharge,
      reverseChargePence: payouts.reverseChargeVatPence,
      cisPence: payouts.cisDeductionPence,
    })
    .from(payouts)
    .where(and(eq(payouts.businessId, scope.businessId), or(...behind)));
  const lateDue = rows.map((r) => r.dueEntryId).filter((id) => !byId.has(id));
  const dueTimes = new Map<string, number>();
  if (lateDue.length)
    for (const row of await scope.tx
      .select({ id: ledgerEntries.id, occurredAt: ledgerEntries.occurredAt })
      .from(ledgerEntries)
      .where(and(eq(ledgerEntries.businessId, scope.businessId), inArray(ledgerEntries.id, lateDue))))
      dueTimes.set(row.id, row.occurredAt.getTime());
  for (const payout of rows) {
    const reversalEntry = byId.get(reversedBy.get(payout.id) ?? '');
    const paid = byId.get(paidBy.get(payout.id) ?? '');
    const due = byId.get(payout.dueEntryId);
    if (reversalEntry)
      reversalEntry.purchaseAt = dueTimes.get(payout.dueEntryId) ?? due?.at ?? reversalEntry.at;
    if (payout.reverseCharge && due) due.reverseChargePence += payout.reverseChargePence;
    if (payout.reverseCharge && reversalEntry) reversalEntry.reverseChargePence -= payout.reverseChargePence;
    if (paid) paid.cisWithheldPence += payout.cisPence;
    if (reversalEntry) reversalEntry.cisWithheldPence -= payout.cisPence;
  }
}

/**
 * The scheme at a moment, from the business's dated registration events and `vat.scheme` history, for
 * an entry no payment explains (a landlord's plan fee, say). Null when the history does not reach back
 * to the moment, so the return says it is unproven rather than borrowing today's setting.
 */
async function resolveSchemes(scope: BusinessScope, found: DatedEntry[]): Promise<void> {
  // A landlord plan refund mirrors one receipt: it is taxed as that receipt was, whenever it is paid back.
  const refunds = found.filter((e) => e.kind === 'plan_fee_refund');
  if (refunds.length) {
    const links = await scope.tx
      .select({
        refundEntryId: landlordCharges.refundEntryId,
        paidAt: ledgerEntries.occurredAt,
        paidRecordedAt: ledgerEntries.createdAt,
      })
      .from(landlordCharges)
      .innerJoin(
        ledgerEntries,
        and(
          eq(ledgerEntries.businessId, landlordCharges.businessId),
          eq(ledgerEntries.id, landlordCharges.ledgerEntryId),
        ),
      )
      .where(
        and(
          eq(landlordCharges.businessId, scope.businessId),
          inArray(
            landlordCharges.refundEntryId,
            refunds.map((e) => e.id),
          ),
        ),
      );
    const original = new Map(links.map((l) => [l.refundEntryId, l]));
    for (const refund of refunds) {
      const link = original.get(refund.id);
      refund.originalAt = link?.paidAt.getTime() ?? null;
      refund.originalRecordedAt = link?.paidRecordedAt.getTime() ?? null;
    }
  }
  let history: ((at: number) => VatScheme | null) | null = null;
  const historyAt = async (at: number) => {
    if (!history) {
      const registered = await scope.tx
        .select({ occurredAt: events.occurredAt, payload: events.payload })
        .from(events)
        .where(
          and(eq(events.businessId, scope.businessId), eq(events.type, 'business.vat_registration_changed')),
        );
      const versions = await readSettingHistory(scope, 'vat.scheme');
      const flips = registered
        .map((r) => ({
          at: r.occurredAt.getTime(),
          on: (r.payload as { vatRegistered: boolean }).vatRegistered,
        }))
        .sort((a, b) => a.at - b.at);
      const changes = versions
        .map((v) => ({ at: v.changedAt.getTime(), scheme: v.value as string }))
        .sort((a, b) => a.at - b.at);
      history = (when) => {
        const flip = flips.filter((f) => f.at <= when).at(-1);
        if (!flip) return null;
        if (!flip.on) return 'not_registered';
        if (!changes.length) return 'standard';
        const change = changes.filter((c) => c.at <= when).at(-1);
        return change ? (change.scheme === 'flat_rate' ? 'flat_rate' : 'standard') : null;
      };
    }
    return history(at);
  };
  for (const entry of found) {
    entry.scheme = entry.payment?.scheme ?? entry.jobScheme;
    if (entry.payment) entry.schemeProved = true;
    else if (entry.jobScheme) entry.schemeProved = entry.jobSchemeAgreed;
    else if (entry.hasTaxPoint) {
      // Only the dated history can say. A provider payment is recorded when it is settled, which can be after the
      // moment it was taken: the scheme applied at settlement, so the history must not have changed between the two.
      const taken = entry.originalAt ?? entry.at;
      const settled = Math.max(taken, entry.originalRecordedAt ?? entry.recordedAt);
      entry.scheme = await historyAt(taken);
      entry.schemeProved = entry.scheme !== null && (await historyAt(settled)) === entry.scheme;
    }
    // A payout is judged by its own tax evidence (a reclaim is standard accounting) and otherwise by the
    // scheme in force when it was approved, never by the customer's payment.
    if (isPayoutAccrual(entry.kind))
      entry.purchaseScheme = net(entry, 'vat_control') !== 0 ? 'standard' : await historyAt(entry.purchaseAt);
  }
}

const net = (entry: DatedEntry, account: LedgerAccount) => entry.net[account] ?? 0;
const cash = (entry: DatedEntry) => net(entry, 'provider_clearing') + net(entry, 'bank');
const isPayoutAccrual = (kind: LedgerEntryKind) =>
  kind === 'contractor_payout_due' || kind === 'contractor_payout_reversed';

// ---------------------------------------------------------------- the VAT return

export const VAT_RETURN_ADVISER_NOTE =
  'These figures come from the ledger and are not filed with HMRC. An adviser checks them before anything is filed.';

/** What the ledger cannot supply: acquisitions from the EU or Northern Ireland and supplies to them. */
export const VAT_RETURN_UNAVAILABLE_BOXES = ['Box 2', 'Box 8', 'Box 9'] as const;

export interface VatReturnBoxes {
  /** Box 1: VAT due on sales, net of VAT given back on refunds, with construction reverse-charge VAT. */
  vatDueOnSalesPence: number;
  /** Box 3: Box 1 and Box 2. Box 2 is not supplied, so it is Box 1. */
  totalVatDuePence: number;
  /** Box 4: VAT reclaimed on what handymen charged, with the same reverse-charge VAT. */
  vatReclaimedPence: number;
  /** Box 5: the difference between Boxes 3 and 4, never negative; `settlement` says which way it runs. */
  netVatPence: number;
  /** Box 6: sales excluding VAT on standard accounting; everything received, VAT included, on the Flat Rate Scheme. */
  /** Null when a sale or refund in the quarter has no provable scheme and its contribution depends on one. */
  salesPence: number | null;
  /** Box 7: purchases excluding VAT. */
  /** Null when a handyman payout has no provable scheme at purchase and its inclusion depends on one. */
  purchasesPence: number | null;
}

export type VatSettlement = 'payable' | 'reclaimable' | 'nil';

export interface VatReturn {
  /** The scheme the quarter's proved sales and purchases were taken under; `mixed` when records prove more than one, `unknown` when none proves any. */
  /** `unknown`: the quarter has entries but no record proves the scheme of any sale in it. */
  scheme: VatScheme | 'mixed' | 'unknown';
  schemes: VatScheme[];
  /** `recorded`: every entry's scheme is proved by its payment, its job's payments or the dated history. `current_fallback`: some are not, and no scheme is claimed for them. */
  schemeBasis: 'recorded' | 'current_fallback';
  /** Today's Flat Rate percentage when any of the quarter was on the scheme; the scheme's rate by quarter is not recorded. */
  flatRateBps: number | null;
  /** The quarter's first and last day, UK dates. */
  periodStart: string;
  periodEnd: string;
  boxes: VatReturnBoxes;
  settlement: VatSettlement;
  unavailableBoxes: string[];
  /** Boxes the quarter's records cannot establish, each with why. Their figure is left out of the CSV. */
  unprovenBoxes: { box: string; reason: string }[];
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
 * business's quarters follow its own VAT stagger). The scheme of each payment is the one recorded
 * on it, so standard accounting, the Flat Rate Scheme and an unregistered stretch each read as they
 * were taxed; the VAT amounts are the ones posted. An entry no record
 * proves the scheme of is claimed under none: the return says so, withholds the boxes that depend on it
 * and keeps the VAT posted.
 */
export async function vatReturnFor(scope: BusinessScope, periodStart: string): Promise<VatReturn> {
  const periodEnd = vatQuarterEnd(periodStart);
  const current = await loadVatAccounting(scope);
  const entries = await entriesBetween(scope, periodStart, periodEnd);
  const recorded = new Set<VatScheme>();
  // A sale or refund no record proves the scheme of (a landlord's plan fee, say) is read under none: only
  // the figure that would depend on a scheme is withheld, the posted VAT stays.
  let unresolved = false;
  let unprovedSales = 0;
  let unprovedPurchases = 0;
  // What a sale or refund adds to Box 6 under each scheme; the entry is provable when they agree.
  const salesUnder = (e: DatedEntry, scheme: VatScheme) => {
    const taken = cash(e) + net(e, 'unallocated_receipts');
    return scheme === 'flat_rate' ? taken : scheme === 'standard' ? taken + net(e, 'vat_control') : 0;
  };
  for (const entry of entries) {
    if (isPayoutAccrual(entry.kind)) {
      if (entry.purchaseScheme) recorded.add(entry.purchaseScheme);
      else {
        unresolved = true;
        // A reverse-charged purchase counts in Box 7 under either registered scheme.
        if (entry.reverseChargePence === 0) unprovedPurchases += 1;
      }
      continue;
    }
    if (!entry.hasTaxPoint) continue;
    if (entry.scheme && entry.schemeProved) recorded.add(entry.scheme);
    else {
      unresolved = true;
      const all = (['flat_rate', 'standard', 'not_registered'] as const).map((x) => salesUnder(entry, x));
      if (new Set(all).size > 1) unprovedSales += 1;
    }
  }
  const schemeBasis = unresolved ? 'current_fallback' : 'recorded';
  // Where the records disagree or say nothing, the figure that depends on it is withheld, never guessed.
  const unprovenBoxes: { box: string; reason: string }[] = [];
  if (unprovedSales)
    unprovenBoxes.push({
      box: 'Box 6',
      reason: `${unprovedSales} sale or refund entries have no single recorded scheme (a job paid under two schemes, or no payment or unchanged history behind them)`,
    });
  if (unprovedPurchases)
    unprovenBoxes.push({
      box: 'Box 7',
      reason: `${unprovedPurchases} handyman payout entries have no recorded scheme at purchase`,
    });
  // Only schemes some record proves: none is borrowed from today's setting.
  const schemes: VatScheme[] = [...recorded].sort();
  // A purchase is registered when it reclaimed or reverse-charged VAT or was approved while registered.
  const registered = (e: DatedEntry) =>
    net(e, 'vat_control') !== 0 ||
    e.reverseChargePence !== 0 ||
    (e.purchaseScheme !== null && e.purchaseScheme !== 'not_registered');

  let vatDue = 0;
  let sales = 0;
  let reclaimed = 0;
  let purchases = 0;
  let reverseCharge = 0;
  for (const entry of entries) {
    if (entry.hasTaxPoint) {
      vatDue -= net(entry, 'vat_control');
      // A refund paid out of an unallocated receipt was never a sale, so it comes off the cash.
      if (entry.schemeProved && entry.scheme) sales += salesUnder(entry, entry.scheme);
      else sales += salesUnder(entry, 'flat_rate');
    } else if (isPayoutAccrual(entry.kind) && registered(entry)) {
      reclaimed += net(entry, 'vat_control');
      // Notice 700/12: a Flat Rate purchase counts in Box 7 only when it is reverse-charged, judged by the scheme at the purchase.
      if (entry.purchaseScheme !== 'flat_rate' || entry.reverseChargePence !== 0)
        purchases += net(entry, 'subcontract_labour') + net(entry, 'materials');
      reverseCharge += entry.reverseChargePence;
    }
  }
  const box1 = vatDue + reverseCharge;
  const box4 = reclaimed + reverseCharge;
  const boxes: VatReturnBoxes = {
    vatDueOnSalesPence: box1,
    totalVatDuePence: box1,
    vatReclaimedPence: box4,
    netVatPence: Math.abs(box1 - box4),
    salesPence: unprovedSales ? null : sales,
    purchasesPence: unprovedPurchases ? null : purchases,
  };
  const settlement: VatSettlement = box1 > box4 ? 'payable' : box1 < box4 ? 'reclaimable' : 'nil';
  const schemeName = schemes.length === 0 ? 'unknown' : schemes.length > 1 ? 'mixed' : schemes[0]!;
  const flatRateBps =
    schemes.includes('flat_rate') && current.scheme === 'flat_rate' ? current.flatRateBps : null;
  const settles = {
    payable: 'to pay to HMRC',
    reclaimable: 'to reclaim from HMRC',
    nil: 'nothing to pay or reclaim',
  };
  const shown = (pence: number | null) => (pence === null ? '' : pounds(pence));
  const lines: [string, string][] = [
    ['Box 1 VAT due on sales', pounds(boxes.vatDueOnSalesPence)],
    ['Box 3 Total VAT due', pounds(boxes.totalVatDuePence)],
    ['Box 4 VAT reclaimed on purchases', pounds(boxes.vatReclaimedPence)],
    [`Box 5 Net VAT ${settles[settlement]}`, pounds(boxes.netVatPence)],
    ['Box 6 Total value of sales', shown(boxes.salesPence)],
    ['Box 7 Total value of purchases', shown(boxes.purchasesPence)],
    ...unprovenBoxes.map((u): [string, string] => [`${u.box} unavailable: ${u.reason}`, '']),
    ...VAT_RETURN_UNAVAILABLE_BOXES.map((box): [string, string] => [`${box} not supplied`, '']),
    ...(schemeBasis === 'current_fallback'
      ? [
          ['Warning: some entries have no provable scheme, so none is claimed for them', ''] as [
            string,
            string,
          ],
        ]
      : []),
  ];
  const csv = csvOf([
    ['Period start', 'Period end', 'Scheme', 'Box', 'Pounds'],
    ...lines.map(([box, value]) => [periodStart, periodEnd, schemeName, box, value]),
  ]);
  return {
    scheme: schemeName,
    schemes,
    schemeBasis,
    flatRateBps,
    periodStart,
    periodEnd,
    boxes,
    settlement,
    unavailableBoxes: [...VAT_RETURN_UNAVAILABLE_BOXES],
    unprovenBoxes,
    adviserNote: VAT_RETURN_ADVISER_NOTE,
    csv,
  };
}

// ---------------------------------------------------------------- the bookkeeping export

export const BOOKKEEPING_ROW_TYPES = [
  'Sale',
  'Refund',
  'Unallocated receipt',
  'Unallocated refund',
  'Payout',
  'CIS deduction booked',
  'Payout VAT',
  'Fee',
] as const;
export type BookkeepingRowType = (typeof BOOKKEEPING_ROW_TYPES)[number];

export interface BookkeepingRow {
  date: string;
  type: BookkeepingRowType;
  /** The job the money is for, or the ledger entry when it belongs to none. */
  reference: string;
  /** Cash that moved through the provider or bank: in is positive, out negative. */
  cashPence: number;
  /** A booking that moved no cash: the CIS deducted from a payout when it is approved, owed to HMRC. */
  bookedPence: number;
  /** VAT on the invoice a payment was taken against, or VAT a handyman charged. Null when no payment explains it, such as a refund. */
  vatChargedPence: number | null;
  /** CIS actually withheld, as the monthly return counts it: when the payout is paid. It moves no cash of its own. */
  cisWithheldPence: number;
  /** What the business owes HMRC for a sale or refund: the same as the VAT charged except on the Flat Rate Scheme. */
  vatLiabilityPence: number;
  /** VAT reclaimed on a handyman's charge. */
  vatReclaimedPence: number;
  /** Construction reverse-charge VAT the business accounts for on both sides of the return. */
  reverseChargeVatPence: number;
}

export interface BookkeepingExport {
  periodStart: string;
  periodEnd: string;
  rows: BookkeepingRow[];
  adviserNote: string;
  csv: string;
}

const EMPTY_AMOUNTS = {
  cashPence: 0,
  bookedPence: 0,
  cisWithheldPence: 0,
  vatChargedPence: 0 as number | null,
  vatLiabilityPence: 0,
  vatReclaimedPence: 0,
  reverseChargeVatPence: 0,
};

/**
 * The VAT on the invoice, signed. A payment records it. Where none does, standard accounting posts
 * exactly that VAT and an unregistered stretch charged none; on the Flat Rate Scheme the ledger holds the
 * percentage owed, not the invoice's VAT, so it is unknown.
 */
function chargedVat(entry: DatedEntry): number | null {
  if (entry.payment) return entry.payment.vatChargedPence;
  if (!entry.schemeProved) return null;
  if (entry.scheme === 'standard') return -net(entry, 'vat_control');
  if (entry.scheme === 'not_registered') return 0;
  return null;
}

/**
 * Sales, refunds, payouts, CIS deductions, fees and VAT between two UK dates, both included, as
 * rows an accountant can import. Cash is its own column, money in positive and out negative; what
 * moves no cash (a CIS deduction booked when a payout is approved) is another, so the cash column
 * reconciles to the bank. Money a customer paid for nothing (an expired checkout) and its refund
 * are their own row types, never a sale. VAT charged, the liability to HMRC and VAT reclaimed are
 * separate columns because on the Flat Rate Scheme the first two differ.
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
    const push = (type: BookkeepingRowType, amounts: Partial<typeof EMPTY_AMOUNTS>) => {
      const row = { ...EMPTY_AMOUNTS, ...amounts };
      if (Object.values(row).some((v) => v !== 0 && v !== null))
        rows.push({ date: entry.date, type, reference, ...row });
    };
    if (entry.hasTaxPoint) {
      const unallocated = net(entry, 'unallocated_receipts');
      const saleCash = cash(entry) + unallocated;
      push(saleCash >= 0 ? 'Sale' : 'Refund', {
        cashPence: saleCash,
        vatChargedPence: chargedVat(entry),
        vatLiabilityPence: -net(entry, 'vat_control'),
      });
      push('Unallocated refund', { cashPence: -unallocated });
    } else if (entry.kind === 'unallocated_receipt') {
      push('Unallocated receipt', { cashPence: cash(entry) });
    }
    if (entry.kind === 'contractor_payout_paid' || entry.kind === 'contractor_payout_reversed') {
      // A reversal mirrors the due entry as well as the paid one; only its cash belongs on this row.
      push('Payout', { cashPence: cash(entry), cisWithheldPence: entry.cisWithheldPence });
    }
    if (isPayoutAccrual(entry.kind)) {
      push('CIS deduction booked', { bookedPence: -net(entry, 'cis_control') });
      push('Payout VAT', {
        vatChargedPence: net(entry, 'vat_control') + net(entry, 'irrecoverable_vat'),
        vatReclaimedPence: net(entry, 'vat_control'),
        reverseChargeVatPence: entry.reverseChargePence,
      });
    }
    const fees = net(entry, 'payment_fees');
    if (fees !== 0) push('Fee', { cashPence: -fees });
  }
  const csv = csvOf([
    [
      'Date',
      'Type',
      'Reference',
      'Cash',
      'Booked, no cash moved',
      'CIS withheld',
      'VAT charged',
      'VAT owed to HMRC',
      'VAT reclaimed',
      'Reverse charge VAT',
    ],
    ...rows.map((r) => [
      r.date,
      r.type,
      r.reference,
      pounds(r.cashPence),
      pounds(r.bookedPence),
      pounds(r.cisWithheldPence),
      r.vatChargedPence === null ? '' : pounds(r.vatChargedPence),
      pounds(r.vatLiabilityPence),
      pounds(r.vatReclaimedPence),
      pounds(r.reverseChargeVatPence),
    ]),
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
