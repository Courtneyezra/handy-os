/**
 * The Offers setting (`marketing.offers`): the business's seasonal offers, each with the dates it is
 * live, the words the website shows and the rules of the gift it gives. Which offer is live is worked
 * out from the clock on every read, so an offer switches on and off by itself with no job or write.
 *
 * Pure: the readers are in @handy-os/desk (`offers.ts`); the setter and the job tag's writer are in
 * @handy-os/quoting (`offers.ts`). The form, the desk and the website read the same record.
 */
import { z } from 'zod';

/** The key a page, a form and a WhatsApp button name an offer by. Closed by the setting, not by code. */
export const OFFER_KEY_PATTERN = /^[a-z][a-z0-9-]{1,47}$/;
export const OfferKey = z.string().regex(OFFER_KEY_PATTERN);

const instant = z.iso.datetime();

/** What the gift is, in the welcome gift's own terms: one small job from the business's fixed-price list. */
export const OfferGift = z.strictObject({
  /** The work kept must come to this, VAT included. */
  minQuotePence: z.number().int().min(0),
  /** Whether a returning customer is left out, as the welcome gift's own rule is. */
  firstTimeOnly: z.boolean(),
  excludeQuotedCategories: z.boolean(),
  /** The gift is a fixed-price service of this many minutes or fewer. */
  maxMinutes: z.number().int().min(1).max(480),
  /** What the handyman is paid for it, in basis points of his normal rate. */
  handymanPayBps: z.number().int().min(0).max(10_000),
});
export type OfferGift = z.infer<typeof OfferGift>;

/** The offer's words a draft may fill {minimum} into. */
export const OFFER_WORD_FIELDS = ['name', 'pageWords', 'whatsappWords'] as const;
export type OfferWordField = (typeof OFFER_WORD_FIELDS)[number];

/**
 * Ends the reason of a Offers version written by someone who held `growth.approve` when they saved it:
 * the record of a founder's own yes, since roles change and a version cannot be judged by them later.
 */
export const FOUNDER_SAVED_REASON = ' (saved by the founder)';

export const Offer = z.strictObject({
  key: OfferKey,
  /** What Ben's thread label, the quote page and the desk call it. */
  name: z.string().trim().min(1).max(60),
  /** The offer in one line, as the website and the desk say it. */
  pageWords: z.string().trim().min(1).max(200),
  /** The fixed first words of the WhatsApp message an offer button sends: how the desk knows it came from the offer. */
  whatsappWords: z.string().trim().min(8).max(200),
  /** The first moment it is live. */
  start: instant,
  /** The advertised closing moment, normally 11:59 pm UK time: a date that does not move. */
  end: instant,
  /** Set by End now: the moment the business ended it early. Quotes already sent keep their gift to `end`. */
  endedAt: instant.optional(),
  /** Whether the website falls snow while it is live. */
  snow: z.boolean(),
  gift: OfferGift,
});
export type Offer = z.infer<typeof Offer>;

export const MAX_OFFERS = 24;

/**
 * The words of each offer that an approved draft wrote with {minimum}, as the code last filled them
 * (`marketing.offer_filled_words`, by offer key): only words still exactly so follow the gift's minimum
 * when it changes. A person's rewrite, or a write by a release that does not know this record, leaves
 * them different and takes them off. It is a record of its own, not a field of the offer, because a
 * release that reads each offer strictly would otherwise hide every offer.
 */
export const OfferFilledWords = z.record(
  OfferKey,
  z.strictObject({
    /** The minimum the code filled into the words below, which may differ from the gift's now. */
    minQuotePence: z.number().int().min(0),
    name: z.string().optional(),
    pageWords: z.string().optional(),
    whatsappWords: z.string().optional(),
  }),
);
export type OfferFilledWords = z.infer<typeof OfferFilledWords>;

/** The setting's value. A refusal's words are the plain reason the desk shows. */
export const OffersSetting = z
  .strictObject({ offers: z.array(Offer).max(MAX_OFFERS) })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.offers.forEach((offer, index) => {
      if (seen.has(offer.key))
        ctx.addIssue({
          code: 'custom',
          path: ['offers', index, 'key'],
          message: `two offers are called ${offer.key}`,
        });
      seen.add(offer.key);
      if (Date.parse(offer.end) <= Date.parse(offer.start))
        ctx.addIssue({
          code: 'custom',
          path: ['offers', index, 'end'],
          message: `${offer.name} ends before it starts`,
        });
    });
    const spans = value.offers
      .map((offer) => ({ offer, from: Date.parse(offer.start), to: offerLastMoment(offer) }))
      .sort((a, b) => a.from - b.from);
    for (let i = 1; i < spans.length; i++)
      if (spans[i]!.from < spans[i - 1]!.to)
        ctx.addIssue({
          code: 'custom',
          path: ['offers'],
          message: `${spans[i - 1]!.offer.name} and ${spans[i]!.offer.name} overlap: only one offer can be on at a time`,
        });
  });
export type OffersSetting = z.infer<typeof OffersSetting>;

/** The last moment an offer is live: its advertised close, or the moment it was ended if that came first. */
export function offerLastMoment(offer: Pick<Offer, 'end' | 'endedAt'>): number {
  const end = Date.parse(offer.end);
  return offer.endedAt ? Math.min(end, Date.parse(offer.endedAt)) : end;
}

/** Whether an offer is live at `now`: inside its dates and not ended early. */
export function offerIsLive(offer: Offer, now: Date): boolean {
  const at = now.getTime();
  return at >= Date.parse(offer.start) && at < offerLastMoment(offer);
}

/** The offer live at `now`, or null. Offers never overlap, so there is at most one. */
export function liveOffer(setting: OffersSetting, now: Date): Offer | null {
  return setting.offers.find((offer) => offerIsLive(offer, now)) ?? null;
}

/**
 * Whether a quote sent at `quotedAt` still has the offer's gift at `now`: it was sent while the
 * offer was live and the advertised close has not passed, even if the offer was ended early.
 */
export function offerHonoursQuote(offer: Offer, quotedAt: Date, now: Date): boolean {
  const sent = quotedAt.getTime();
  return (
    sent >= Date.parse(offer.start) && sent < offerLastMoment(offer) && now.getTime() < Date.parse(offer.end)
  );
}

/** The offer a WhatsApp message names by its fixed words, only while it is live. */
export function offerNamedByWords(setting: OffersSetting, words: string, now: Date): Offer | null {
  const live = liveOffer(setting, now);
  if (!live) return null;
  const squash = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();
  return squash(words).includes(squash(live.whatsappWords)) ? live : null;
}

/**
 * The gift's terms as one value the panel echoes when it approves what it showed: an approval whose
 * value is not the gift the code copies at that moment is refused, so a founder never publishes terms
 * they did not see.
 */
export const offerGiftRevision = (gift: OfferGift): string =>
  [
    gift.minQuotePence,
    gift.firstTimeOnly,
    gift.excludeQuotedCategories,
    gift.maxMinutes,
    gift.handymanPayBps,
  ].join('/');

/** A sum as the customer reads it: `£100`, `£150.50`. */
export const offerPounds = (pence: number) => `£${pence % 100 ? (pence / 100).toFixed(2) : pence / 100}`;

/** An offer's closing moment as the customer reads it: "Sunday 20 December", UK time. */
export const offerCloseDay = (offer: Pick<Offer, 'end'>): string =>
  new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'Europe/London',
  })
    .format(new Date(offer.end))
    .replace(',', '');

/** An offer's closing time as the customer reads it: "11:59 pm", UK time. */
export const offerCloseTime = (offer: Pick<Offer, 'end'>): string =>
  new Intl.DateTimeFormat('en-GB', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Europe/London',
  })
    .format(new Date(offer.end))
    .replace(/\s?([ap])m$/i, (_, m: string) => ` ${m.toLowerCase()}m`);

/**
 * What the desk may say about the live offer: the `current_offer` knowledge token. It holds every
 * fact the desk can state (the name, the words, the closing day, the minimum and the size of the gift),
 * so a reply that cites the entry states no figure the record cannot back.
 */
export const offerDeskWords = (offer: Offer): string =>
  `${offer.name}: ${offer.pageWords.replace(/[.\s]+$/, '')}. It runs until ${offerCloseTime(offer)} on ${offerCloseDay(offer)}, and it's one small job of up to ${offer.gift.maxMinutes} minutes from our small-jobs list, once per booking, on a booking of ${offerPounds(offer.gift.minQuotePence)} or more${offer.gift.firstTimeOnly ? ', for first-time customers only' : ''}.`;

/** The Christmas 2026 offer: one small job on us with any job over £100, until 11:59 pm on Sunday 20 December. */
export const CHRISTMAS_OFFER: Offer = {
  key: 'christmas-2026',
  name: 'Christmas offer',
  pageWords: 'Book a job over £100 and get one small job on us, done on the same visit.',
  whatsappWords: 'Hi Handy, I’d like the Christmas offer: one small job on us',
  start: '2026-12-01T00:00:00.000Z',
  // December is GMT, so 11:59 pm UK time is 23:59 UTC.
  end: '2026-12-20T23:59:59.999Z',
  snow: true,
  gift: {
    minQuotePence: 10_000,
    firstTimeOnly: false,
    excludeQuotedCategories: true,
    maxMinutes: 45,
    handymanPayBps: 10_000,
  },
};

/**
 * The New Year 2027 offer: one small job on us with any job over £100, from Monday 28 December to
 * 11:59 pm on Sunday 31 January. No snow.
 */
export const NEW_YEAR_OFFER: Offer = {
  key: 'new-year-2027',
  name: 'New Year fix list',
  pageWords:
    'Book a job over £100 and pick one small job on us, done on the same visit. Start the year with the draughts, drips and damp sorted.',
  whatsappWords: 'Hi Handy, I’d like the New Year fix list offer: one small job on us',
  start: '2026-12-28T00:00:00.000Z',
  // January is GMT, so 11:59 pm UK time is 23:59 UTC.
  end: '2027-01-31T23:59:59.999Z',
  snow: false,
  gift: {
    minQuotePence: 10_000,
    firstTimeOnly: false,
    excludeQuotedCategories: true,
    maxMinutes: 45,
    handymanPayBps: 10_000,
  },
};

/**
 * What a business holds until it sets its own: the ended Christmas offer, then the New Year offer. A
 * business that has saved its own offers list holds that list instead, and the default is not read.
 */
export const DEFAULT_OFFERS: OffersSetting = { offers: [CHRISTMAS_OFFER, NEW_YEAR_OFFER] };

/**
 * What the website may read about the live offer: no personal data, nothing about any customer.
 * `offer` is null when none is live.
 */
export const PublicOfferView = z.strictObject({
  offer: z
    .strictObject({
      key: OfferKey,
      name: z.string(),
      pageWords: z.string(),
      whatsappWords: z.string(),
      start: instant,
      end: instant,
      snow: z.boolean(),
      minQuotePence: z.number().int().nonnegative(),
      maxMinutes: z.number().int().positive(),
      /** Whether the gift is a different kind of work from the job booked: the page's terms say so only then. */
      excludeQuotedCategories: z.boolean(),
      /** Whether a returning customer is left out: the page's terms say so, since the quote enforces it. */
      firstTimeOnly: z.boolean(),
    })
    .nullable(),
});
export type PublicOfferView = z.infer<typeof PublicOfferView>;

/** The public read: no sign-in, answers for one business, cached for about a minute. */
export const PUBLIC_OFFER_PATH = '/public/v1/offer';
export const publicOfferPath = (businessId: string): string =>
  `${PUBLIC_OFFER_PATH}/${encodeURIComponent(businessId)}`;
export const PUBLIC_OFFER_CACHE_SECONDS = 60;

export const publicOfferOf = (offer: Offer | null): PublicOfferView => ({
  offer: offer
    ? {
        key: offer.key,
        name: offer.name,
        pageWords: offer.pageWords,
        whatsappWords: offer.whatsappWords,
        start: offer.start,
        end: offer.end,
        snow: offer.snow,
        minQuotePence: offer.gift.minQuotePence,
        maxMinutes: offer.gift.maxMinutes,
        excludeQuotedCategories: offer.gift.excludeQuotedCategories,
        firstTimeOnly: offer.gift.firstTimeOnly,
      }
    : null,
});
