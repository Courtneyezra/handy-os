/**
 * Which one handyman's price the quote page shows beside her default, and how the rest fold away.
 *
 * Her default is Handy's own price (the founder's decision of 27 Nov 2026: one price chosen for
 * her, the handymen's prices a calm bonus). At most one offer is shown inline: the one that beats
 * the default most, and only one that beats it at all, on price or on day. The rest fold into one
 * line. Nothing here prices anything: every figure is the API's.
 */
import type { PickOffer } from './model';

/** Two prices this close (in pence) are treated as the same, and the sooner day decides. */
export const CLOSE_PENCE = 500;

/**
 * The offer that beats the default most: cheaper first, and among those within £5 of the cheapest,
 * the sooner one. An offer neither cheaper nor sooner than the default is never chosen, nor one
 * that cannot be booked for the jobs she keeps. Null when none beats it.
 */
export function bestAlternative(
  offers: readonly PickOffer[],
  instant: { pricePence: number; day: string | null },
): PickOffer | null {
  const better = offers.filter(
    (offer) =>
      !offer.unbookable &&
      (offer.pricePence < instant.pricePence || (instant.day !== null && offer.day < instant.day)),
  );
  if (better.length === 0) return null;
  const cheapest = Math.min(...better.map((offer) => offer.pricePence));
  return (
    better
      .filter((offer) => offer.pricePence - cheapest <= CLOSE_PENCE)
      .sort(
        (a, b) => a.day.localeCompare(b.day) || a.pricePence - b.pricePence || a.id.localeCompare(b.id),
      )[0] ?? null
  );
}

/** The one line the other prices fold into: "2 more handymen priced it". */
export function foldWords(count: number, more: boolean): string {
  const who = count === 1 ? 'handyman' : 'handymen';
  return `${count} ${more ? 'more ' : ''}${who} priced it`;
}
