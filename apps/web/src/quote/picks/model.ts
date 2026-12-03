/**
 * What the page works with, read from the API's `QuotePicksView` (`@handy-os/contracts`), in the
 * shape the cards read. The page decides nothing here.
 */
import type { QuotePicksView } from '@handy-os/contracts';

export interface PicksModel {
  mode: 'instant' | 'guide';
  /** Handy's price, bookable at once with the first available handyman. */
  instant: {
    pricePence: number;
    depositPence: number;
    /** Sold fast-track (22 Nov 2026): the price includes a premium for booking now. */
    fastTrack: boolean;
    /** The scope was unsure: priced at the top of the guide, checked against her photos first. */
    checkFirst: boolean;
    /** The days an eligible handyman could start it, soonest first. */
    days: NonNullable<QuotePicksView['instant']>['days'];
    /** Handy's price done faster, with no day picked: its price and last day. Null where not offered. */
    priority: NonNullable<QuotePicksView['instant']>['priority'];
  } | null;
  guide: { lowPence: number; highPence: number } | null;
  /** Once booked: who and when. No handyman on an instant booking nobody has claimed yet. */
  booked: QuotePicksView['booked'];
}

export function modelOf(view: QuotePicksView): PicksModel {
  return {
    mode: view.mode,
    instant: view.instant
      ? {
          pricePence: view.instant.totalPence,
          depositPence: view.instant.depositPence,
          fastTrack: view.instant.fastTrack !== null,
          checkFirst: view.instant.checkFirst,
          days: view.instant.days,
          priority: view.instant.priority,
        }
      : null,
    guide: view.guide,
    booked: view.booked,
  };
}
