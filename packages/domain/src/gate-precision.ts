/**
 * Gate precision (PRD.md section 10; EVALS.md section 5; WORK-PACKAGES.md WP4): the share of gate
 * passes whose quote was sent with at most minor edits, per category. The handyman's edits are the
 * quote label (PRD.md section 2, confirmed tension 1), so a pass whose draft he had to rework is a
 * pass the gate should not have made.
 *
 * An edit is minor when no line was added or removed and the total moved by no more than the
 * taxonomy's `minorEditMaxTotalChange` (a fraction of the draft's total). A pass whose quote has
 * not been sent yet is pending and counts toward neither side; a pass the quoter reopened is
 * counted apart, because the quote that was sent belongs to the later pass.
 *
 * Pure: `readGatePrecision` in @handy-os/desk reads the passes from the decision log and the quote
 * versions from the event record, and hands them here.
 */

/** A quote version as the metric compares it: its total, and one key per line. */
export interface QuoteSnapshot {
  totalPence: number;
  /** One key per line, such as its category; a key added or removed is a line added or removed. */
  lineKeys: readonly string[];
}

export type QuoteEditSeverity = 'none' | 'minor' | 'major';

function sameMultiset(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const x = [...a].sort();
  const y = [...b].sort();
  return x.every((k, i) => k === y[i]);
}

/** How far the version sent is from the engine's draft. */
export function quoteEditSeverity(
  draft: QuoteSnapshot,
  sent: QuoteSnapshot,
  maxTotalChange: number,
): QuoteEditSeverity {
  if (!sameMultiset(draft.lineKeys, sent.lineKeys)) return 'major';
  if (draft.totalPence === sent.totalPence) return 'none';
  const change = Math.abs(sent.totalPence - draft.totalPence) / Math.max(draft.totalPence, 1);
  return change <= maxTotalChange ? 'minor' : 'major';
}

/** One gate pass and what became of its quote. */
export interface GatePassOutcome {
  category: string;
  /** `sent` once the handyman approved a version for the customer; `reopened` when the quoter reopened the gate first. */
  outcome: { kind: 'pending' } | { kind: 'reopened' } | { kind: 'sent'; severity: QuoteEditSeverity };
}

export interface GatePrecisionTally {
  passes: number;
  pending: number;
  reopened: number;
  sent: number;
  /** Sent with no edit or a minor one. */
  precise: number;
  /** `precise / sent`; null until a quote has been sent. */
  precision: number | null;
}

export interface GatePrecision {
  perCategory: Record<string, GatePrecisionTally>;
  overall: GatePrecisionTally;
}

const emptyTally = (): GatePrecisionTally => ({
  passes: 0,
  pending: 0,
  reopened: 0,
  sent: 0,
  precise: 0,
  precision: null,
});

function add(t: GatePrecisionTally, o: GatePassOutcome['outcome']): void {
  t.passes++;
  if (o.kind === 'pending') t.pending++;
  else if (o.kind === 'reopened') t.reopened++;
  else {
    t.sent++;
    if (o.severity !== 'major') t.precise++;
  }
  t.precision = t.sent ? t.precise / t.sent : null;
}

/** Gate precision per category and overall. */
export function gatePrecision(passes: readonly GatePassOutcome[]): GatePrecision {
  const perCategory: Record<string, GatePrecisionTally> = {};
  const overall = emptyTally();
  for (const p of passes) {
    add((perCategory[p.category] ??= emptyTally()), p.outcome);
    add(overall, p.outcome);
  }
  return { perCategory, overall };
}
