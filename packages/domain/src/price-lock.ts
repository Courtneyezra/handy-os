/**
 * THE price lock, and what reissuing a lapsed quote does to its price. One definition, for the quote
 * page, the charge and the one price writer.
 *
 * A quote's price is held from the moment the customer first opens it: an unopened quote does not
 * lapse, because the clock runs from the open (answer 142). How long it is held depends on the
 * price. Once it lapses the quote shows as expired and nothing is reissued by itself (answer 153).
 *
 * Asked to reissue, the rule is: once, at five per cent over the price that lapsed, rounded up to
 * the pound (`uplift`), or at the same price when our own delay caused the lapse (`held`, answer
 * 141); then once more at the price the reissue set (`renewal`, answer 180). What happens after that
 * has not been ruled, so nothing is offered.
 *
 * The lock lengths are lifted from handyservices-app (`quoteValidityMs`, server/quotes.ts).
 */

const HOUR_MS = 60 * 60 * 1000;

/** How long a price is held from the first open, in hours: longer for a bigger job, which takes longer to decide on. */
export function priceLockHours(totalPence: number): number {
  if (totalPence >= 100_000) return 7 * 24;
  if (totalPence >= 25_000) return 72;
  return 48;
}

/** When a price first opened at `openedAt` stops being held. */
export function priceLockExpiry(openedAt: Date, totalPence: number): Date {
  return new Date(openedAt.getTime() + priceLockHours(totalPence) * HOUR_MS);
}

/** `unopened`: nobody has opened it, so nothing is running. `live`: held. `lapsed`: the hold has passed. */
export type PriceLockState = 'unopened' | 'live' | 'lapsed';

export function priceLockState(lock: { lockedUntil: Date } | null | undefined, now: Date): PriceLockState {
  if (!lock) return 'unopened';
  return now.getTime() < lock.lockedUntil.getTime() ? 'live' : 'lapsed';
}

/** What a reissue did to the price. */
export type ReissueKind = 'uplift' | 'held' | 'renewal';

/** The uplift on the one reissue, in basis points: five per cent. */
export const REISSUE_UPLIFT_BPS = 500;

/**
 * The reissue a lapsed version may have, from what the version itself was. Null when it has had its
 * reissue and its renewal: nothing further has been ruled.
 */
export function nextReissue(previous: ReissueKind | null, ourDelay = false): ReissueKind | null {
  if (previous === null) return ourDelay ? 'held' : 'uplift';
  return previous === 'renewal' ? null : 'renewal';
}

/** The total a reissue of this kind gives: five per cent more, rounded up to the pound, or the same. */
export function reissuedTotalPence(totalPence: number, kind: ReissueKind): number {
  if (!Number.isSafeInteger(totalPence) || totalPence < 0)
    throw new RangeError(`a total is a whole number of pence, zero or more, not ${totalPence}`);
  if (kind !== 'uplift') return totalPence;
  return Math.ceil((totalPence * (10_000 + REISSUE_UPLIFT_BPS)) / 1_000_000) * 100;
}
