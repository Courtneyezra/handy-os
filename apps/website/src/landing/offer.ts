/** The seasonal offer as the pages use it: its words, its closing moment and whether it shows snow. */

/**
 * What the public read answers for the offer that is live (`PublicOfferView` in the contracts): no
 * personal data, and `offer` is null when none is live.
 */
export interface PublicOffer {
  key: string;
  name: string;
  /** The offer in one line. */
  pageWords: string;
  /** The first words of a WhatsApp message from the offer's button: how the desk tells its contacts. */
  whatsappWords: string;
  start: string;
  /** The advertised closing moment. */
  end: string;
  snow: boolean;
  minQuotePence: number;
  maxMinutes: number;
  /** The gift is a different kind of work from the job booked. */
  excludeQuotedCategories: boolean;
  /** A returning customer is left out, as the quote enforces. */
  firstTimeOnly?: boolean;
}

/** What the hero, the strip and the buttons say, all written from one {@link PublicOffer}. */
export interface LiveOffer {
  /** The key every button of the offer sends, so the desk and the visit counts can tell its contacts. */
  key: string;
  name: string;
  /** The small pill above the figure: `Christmas offer · book by 20 Dec`. */
  eyebrow: string;
  /** The one big figure, with its unit and a note under it: `+1`, `small job on us`, `On the same visit`. */
  figure: string;
  per: string;
  note: string;
  /** Two sentences; the second is drawn in amber. */
  headline: string;
  lede: string;
  /** One short line: `Book by Sunday 20 December`. */
  datePill: string;
  /** The conditions beside the offer, as the ASA expects: the closing date and the gift's limits. */
  terms: string;
  /** The home page's one line. */
  strip: string;
  /** What a WhatsApp button sends: the read's own words, so the desk always tells the offer's contacts. */
  whatsapp: string;
  /** The advertised closing moment; the page stops showing the offer after it, whatever it was built with. */
  endsAt: string;
  snow: boolean;
}

/** Where the public read answers, by the business. */
export const offerPath = (businessId: string): string => `/public/v1/offer/${encodeURIComponent(businessId)}`;

const when = (instant: string, options: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', ...options }).format(new Date(instant));

/** Every offer on the calendar is the same kind: one small job on us with a job over a minimum. */
export function toLiveOffer(offer: PublicOffer): LiveOffer {
  const long = when(offer.end, { weekday: 'long', day: 'numeric', month: 'long' });
  const short = when(offer.end, { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
  const tiny = when(offer.end, { day: 'numeric', month: 'short' });
  const minimum = `£${offer.minQuotePence / 100}`;
  return {
    key: offer.key,
    name: offer.name,
    eyebrow: `${offer.name} · book by ${tiny}`,
    figure: '+1',
    per: 'small job on us',
    note: 'On the same visit',
    headline: 'Send us your list. One more small job is on us.',
    lede: offer.pageWords,
    datePill: `Book by ${long}`,
    terms: `A job over ${minimum}, booked with its deposit paid by 11:59 pm on ${long}. Pick one job of up to ${offer.maxMinutes} minutes from our small-jobs list${offer.excludeQuotedCategories ? ', in a different kind of work from the job you book,' : ','} done on the same visit. One per booking${offer.firstTimeOnly ? ', for first-time customers only' : ''}.`,
    strip: `${offer.snow ? '❄ ' : ''}${offer.name}: book a job over ${minimum} by ${short} and pick one small job on us${offer.firstTimeOnly ? ' (first-time customers only)' : ''}.`,
    whatsapp: offer.whatsappWords,
    endsAt: offer.end,
    snow: offer.snow,
  };
}

const TEXT_FIELDS = ['key', 'name', 'pageWords', 'whatsappWords', 'start', 'end'] as const;

/** A live offer from the public read's answer, or null when none is live or the answer is not one. */
export function readLiveOffer(answer: unknown, now: number = Date.now()): LiveOffer | null {
  const offer = (answer as { offer?: unknown } | null)?.offer;
  if (!offer || typeof offer !== 'object') return null;
  const read = offer as Record<string, unknown>;
  if (TEXT_FIELDS.some((field) => typeof read[field] !== 'string' || read[field] === '')) return null;
  if (!Number.isFinite(read.minQuotePence) || !Number.isFinite(read.maxMinutes)) return null;
  if (!Number.isFinite(Date.parse(read.start as string)) || !Number.isFinite(Date.parse(read.end as string)))
    return null;
  if (now < Date.parse(read.start as string)) return null;
  const live = toLiveOffer({
    ...read,
    snow: read.snow === true,
    excludeQuotedCategories: read.excludeQuotedCategories === true,
  } as unknown as PublicOffer);
  return isLive(live, now) ? live : null;
}

/** A page built before the close or cached after it still shows the offer only until its closing moment. */
export function isLive(offer: LiveOffer, now: number = Date.now()): boolean {
  return now < Date.parse(offer.endsAt);
}
