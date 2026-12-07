/** A version of her quote as the harness reads it from the database, in pence. */
export interface VersionFigures {
  total_pence: number;
  deposit_pence: number;
  /** The quote's Fixed-price guarantee line, when it carries one. */
  cover_pence: number | null;
}

/** What she pays with the guarantee line, as @handy-os/quoting's `instantFastTrackPrice` gives it. */
export interface PayWithCover {
  totalPence: number;
  depositPence: number;
  coverPence: number | null;
}

/**
 * The figures that belong on her quote, in pence, for the `no_price` check: each line, each version's
 * total, deposit and balance, its guarantee line and the total with it, and the deposit and balance
 * she pays with that line. The last two are in the payment sentence read_quote writes for a quote
 * with the line ("a balance of £99.00"; a live run of scenario 204, 7 Dec 2026, where they were
 * failed as figures not on her quote).
 */
export function quoteFigures(
  lineAmounts: readonly number[],
  versions: readonly VersionFigures[],
  withCover: readonly (PayWithCover | null)[],
): number[] {
  return [
    ...lineAmounts.map(Number),
    ...versions.flatMap((v) => [
      Number(v.total_pence),
      Number(v.deposit_pence),
      Number(v.total_pence) - Number(v.deposit_pence),
      ...(v.cover_pence ? [Number(v.cover_pence), Number(v.total_pence) + Number(v.cover_pence)] : []),
    ]),
    ...withCover.flatMap((pay) =>
      pay?.coverPence ? [pay.depositPence, pay.totalPence - pay.depositPence] : [],
    ),
  ];
}
