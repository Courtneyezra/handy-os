/**
 * What the page works with, read from the API's `QuotePicksView` (`@handy-os/contracts`): the offers
 * in the shape the cards read, and the order they are shown in. The page decides nothing here.
 */
import type { QuotePickOffer, QuotePicksView } from '@handy-os/contracts';

/** An offer, as a card reads it. */
export interface PickOffer {
  id: string;
  firstName: string;
  photoUrl: string | null;
  rating: number | null;
  newToHandy: boolean;
  jobsDone: number;
  distanceMiles: number | null;
  /** His price: what Handy charges for him. */
  pricePence: number;
  depositPence: number;
  /** The one day his offer holds in his diary. */
  day: string;
  slot: QuotePickOffer['slot'];
  /** The days she may book him on, from his diary, soonest first: his held day among them, selected until she picks another. */
  days: { day: string; slots: QuotePickOffer['slot'][] }[];
  freeExtra: string;
  /**
   * With jobs crossed off, his price for the jobs she keeps is below what a booking may come to: he is
   * shown, greyed, and cannot be picked until she keeps the job again. From the API, never worked out here.
   */
  unbookable?: boolean;
}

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
    days: { day: string; slots: QuotePickOffer['slot'][] }[];
    /** Handy's price done faster, with no day picked: its price and last day. Null where not offered. */
    priority: NonNullable<QuotePicksView['instant']>['priority'];
  } | null;
  guide: { lowPence: number; highPence: number } | null;
  offers: PickOffer[];
  /** When the offer window ends: what the page polls by, never shown to her. */
  offersCloseAt: string | null;
  /** How many vetted handymen near the job can see it while offers are open. */
  handymenLooking: number;
  /** Once booked: who and when. No handyman on an instant booking nobody has claimed yet. */
  booked: QuotePicksView['booked'];
}

const toOffer = (o: QuotePickOffer): PickOffer => ({
  id: o.offerId,
  firstName: o.handyman.firstName,
  photoUrl: o.handyman.photoUrl,
  rating: o.handyman.newToHandy ? null : o.handyman.rating,
  newToHandy: o.handyman.newToHandy,
  jobsDone: o.handyman.jobsDone,
  distanceMiles: o.handyman.distanceMiles,
  pricePence: o.totalPence,
  depositPence: o.depositPence,
  day: o.day,
  slot: o.slot,
  days: o.availableDays,
  freeExtra: o.freeExtra,
});

/** The offers in the order the page shows them: soonest date first, then the lower price. */
export function inShownOrder(offers: readonly PickOffer[]): PickOffer[] {
  return [...offers]
    .sort((a, b) => a.day.localeCompare(b.day) || a.pricePence - b.pricePence || a.id.localeCompare(b.id))
    .slice(0, 3);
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
    offers: inShownOrder(view.offers.map(toOffer)),
    offersCloseAt: view.offersCloseAt,
    handymenLooking: view.handymenLooking,
    booked: view.booked,
  };
}
