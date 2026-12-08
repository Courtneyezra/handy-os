/** The seasonal offer as the pages use it: its words, its closing moment and whether it shows snow. */

/** What the public read answers for the offer that is live, and what the build writes into the page. */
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
  /** What a WhatsApp button sends, so the inbound path can tell the offer's contacts. */
  whatsapp: string;
  /** The advertised closing moment; the page stops showing the offer after it, whatever it was built with. */
  endsAt: string;
  snow: boolean;
}

/** Where the public read answers, by the business. */
export const offerPath = (businessId: string): string => `/public/v1/offer/${encodeURIComponent(businessId)}`;

const TEXT_FIELDS = [
  'key',
  'name',
  'eyebrow',
  'figure',
  'per',
  'note',
  'headline',
  'lede',
  'datePill',
  'terms',
  'strip',
  'whatsapp',
  'endsAt',
] as const;

/** A live offer from the public read's answer, or null when none is live or the answer is not one. */
export function readLiveOffer(answer: unknown, now: number = Date.now()): LiveOffer | null {
  const offer = (answer as { offer?: unknown } | null)?.offer;
  if (!offer || typeof offer !== 'object') return null;
  const read = offer as Record<string, unknown>;
  if (TEXT_FIELDS.some((field) => typeof read[field] !== 'string' || read[field] === '')) return null;
  const live = { ...read, snow: read.snow === true } as unknown as LiveOffer;
  return isLive(live, now) ? live : null;
}

/** A page built before the close or cached after it still shows the offer only until its closing moment. */
export function isLive(offer: LiveOffer, now: number = Date.now()): boolean {
  return now < Date.parse(offer.endsAt);
}
