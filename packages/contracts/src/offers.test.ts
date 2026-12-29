/**
 * The Offers setting's rules (HAO-723 piece 1): an offer is live by its dates, offers never overlap,
 * a quote made while an offer was live keeps its gift to the advertised close, and the fixed
 * WhatsApp words name the offer only while it is live.
 */
import { describe, expect, it } from 'vitest';
import {
  CHRISTMAS_OFFER,
  DEFAULT_OFFERS,
  NEW_YEAR_OFFER,
  liveOffer,
  offerCloseDay,
  offerDeskWords,
  offerHonoursQuote,
  offerNamedByWords,
  OffersSetting,
  publicOfferOf,
  PublicOfferView,
} from './offers';

const at = (iso: string) => new Date(iso);

describe('the Christmas offer a business holds until it sets its own', () => {
  it.each([
    ['before it starts', '2026-11-30T23:59:59Z', false],
    ['the first moment', '2026-12-01T00:00:00Z', true],
    ['the evening of the closing day, UK time', '2026-12-20T23:58:00Z', true],
    ['after 11:59 pm on 20 December', '2026-12-21T00:00:00Z', false],
  ])('is live %s: %s → %s', (_when, moment, live) => {
    expect(liveOffer(DEFAULT_OFFERS, at(moment))?.key ?? null).toBe(live ? 'christmas-2026' : null);
  });

  it('closes on Sunday 20 December and the desk can say so', () => {
    expect(offerCloseDay(CHRISTMAS_OFFER)).toBe('Sunday 20 December');
    expect(offerDeskWords(CHRISTMAS_OFFER)).toContain('£100');
    expect(offerDeskWords(CHRISTMAS_OFFER)).toContain('45 minutes');
    expect(offerDeskWords(CHRISTMAS_OFFER)).not.toContain('first-time');
    expect(
      offerDeskWords({ ...CHRISTMAS_OFFER, gift: { ...CHRISTMAS_OFFER.gift, firstTimeOnly: true } }),
    ).toContain('for first-time customers only');
    expect(
      publicOfferOf({ ...CHRISTMAS_OFFER, gift: { ...CHRISTMAS_OFFER.gift, firstTimeOnly: true } }).offer,
    ).toMatchObject({ firstTimeOnly: true });
  });
});

describe('the setting', () => {
  const offer = (key: string, start: string, end: string) => ({
    ...CHRISTMAS_OFFER,
    key,
    name: key,
    start,
    end,
  });

  it('refuses two offers that overlap, in plain words', () => {
    const result = OffersSetting.safeParse({
      offers: [
        offer('spring', '2026-12-01T00:00:00Z', '2026-12-10T00:00:00Z'),
        offer('summer', '2026-12-09T00:00:00Z', '2026-12-15T00:00:00Z'),
      ],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(
      'spring and summer overlap: only one offer can be on at a time',
    );
  });

  it('allows an offer to start the moment another ends', () => {
    expect(
      OffersSetting.safeParse({
        offers: [
          offer('spring', '2026-12-01T00:00:00Z', '2026-12-10T00:00:00Z'),
          offer('summer', '2026-12-10T00:00:00Z', '2026-12-15T00:00:00Z'),
        ],
      }).success,
    ).toBe(true);
  });

  it('refuses an end before its start', () => {
    const result = OffersSetting.safeParse({
      offers: [offer('spring', '2026-12-10T00:00:00Z', '2026-12-01T00:00:00Z')],
    });
    expect(result.error?.issues[0]?.message).toBe('spring ends before it starts');
  });

  it('lets an ended-early offer free its days for the next one', () => {
    const ended = {
      ...offer('spring', '2026-12-01T00:00:00Z', '2026-12-20T00:00:00Z'),
      endedAt: '2026-12-05T00:00:00Z',
    };
    expect(
      OffersSetting.safeParse({
        offers: [ended, offer('summer', '2026-12-06T00:00:00Z', '2026-12-10T00:00:00Z')],
      }).success,
    ).toBe(true);
  });
});

describe('a quote made while an offer was live', () => {
  const ended = { ...CHRISTMAS_OFFER, endedAt: '2026-12-10T12:00:00Z' };
  it('keeps the gift until the advertised close even after End now', () => {
    expect(offerHonoursQuote(ended, at('2026-12-09T09:00:00Z'), at('2026-12-15T09:00:00Z'))).toBe(true);
  });
  it('is not honoured once the advertised close has passed', () => {
    expect(offerHonoursQuote(CHRISTMAS_OFFER, at('2026-12-09T09:00:00Z'), at('2026-12-21T00:00:00Z'))).toBe(
      false,
    );
  });
  it('is not given to a quote made after End now', () => {
    expect(offerHonoursQuote(ended, at('2026-12-11T09:00:00Z'), at('2026-12-12T09:00:00Z'))).toBe(false);
  });
});

describe('the offer’s fixed WhatsApp words', () => {
  it('name the offer while it is live, whatever the spacing and case', () => {
    const body = `  ${CHRISTMAS_OFFER.whatsappWords.toUpperCase()}\n\nmy tap drips`;
    expect(offerNamedByWords(DEFAULT_OFFERS, body, at('2026-12-10T10:00:00Z'))?.key).toBe('christmas-2026');
  });
  it('name nothing after the close or in another message', () => {
    expect(
      offerNamedByWords(DEFAULT_OFFERS, CHRISTMAS_OFFER.whatsappWords, at('2026-12-22T10:00:00Z')),
    ).toBeNull();
    expect(offerNamedByWords(DEFAULT_OFFERS, 'Hi, my tap drips', at('2026-12-10T10:00:00Z'))).toBeNull();
  });
});

describe('the public read', () => {
  it('holds the offer’s words and dates and nothing about a person', () => {
    const view = publicOfferOf(CHRISTMAS_OFFER);
    expect(PublicOfferView.parse(view)).toEqual(view);
    expect(Object.keys(view.offer!).sort()).toEqual(
      [
        'end',
        'excludeQuotedCategories',
        'firstTimeOnly',
        'key',
        'maxMinutes',
        'minQuotePence',
        'name',
        'pageWords',
        'snow',
        'start',
        'whatsappWords',
      ].sort(),
    );
  });
  it('answers none when no offer is live', () => {
    expect(publicOfferOf(null)).toEqual({ offer: null });
  });
});

describe('the desk words follow the offer’s own closing time (HAO-723)', () => {
  it('names the close the offer holds, not a fixed one', () => {
    expect(offerDeskWords(CHRISTMAS_OFFER)).toContain('until 11:59 pm on Sunday 20 December');
    const earlier = { ...CHRISTMAS_OFFER, end: '2026-12-20T17:30:00.000Z' };
    expect(offerDeskWords(earlier)).toContain('until 5:30 pm on Sunday 20 December');
  });
});

describe('the New Year offer a business holds until it sets its own', () => {
  it.each([
    ['the Christmas offer has ended', '2026-12-21T00:00:00Z', null],
    ['no offer between the two', '2026-12-27T23:59:59Z', null],
    ['the first moment, Monday 28 December, 00:00 UK time', '2026-12-28T00:00:00Z', 'new-year-2027'],
    ['the evening of the closing day', '2027-01-31T23:58:00Z', 'new-year-2027'],
    ['after 11:59 pm on 31 January', '2027-02-01T00:00:00Z', null],
  ])('%s: %s', (_when, moment, key) => {
    expect(liveOffer(DEFAULT_OFFERS, at(moment))?.key ?? null).toBe(key);
  });

  it('says its close and its gift to the desk, with no snow', () => {
    expect(NEW_YEAR_OFFER.snow).toBe(false);
    expect(offerCloseDay(NEW_YEAR_OFFER)).toBe('Sunday 31 January');
    expect(offerDeskWords(NEW_YEAR_OFFER)).toContain('until 11:59 pm on Sunday 31 January');
    expect(offerDeskWords(NEW_YEAR_OFFER)).toContain('£100');
    expect(offerDeskWords(NEW_YEAR_OFFER)).toContain('45 minutes');
  });

  it('keeps the Christmas offer’s quotes honoured to its own close, not the New Year’s', () => {
    expect(offerHonoursQuote(CHRISTMAS_OFFER, at('2026-12-19T09:00:00Z'), at('2026-12-28T09:00:00Z'))).toBe(
      false,
    );
  });
});

describe('the setting holding both default offers', () => {
  it('is a valid setting: the two offers do not overlap', () => {
    expect(OffersSetting.safeParse(DEFAULT_OFFERS).success).toBe(true);
  });
});

describe('a response from the API of the release before offer drafts', () => {
  // Intent: the web app and the API deploy in no fixed order, so the new browser must still read the old
  // API's Offers and growth responses and keep the manual flow working.
  it('is read with no drafts and no gift', async () => {
    const { DeskOffersView } = await import('./api-offers');
    const { GrowthDraftView } = await import('./growth-drafts');
    expect(DeskOffersView.parse({ today: '2026-12-08', offers: [] }).drafts).toEqual([]);
    const page = GrowthDraftView.parse({
      id: '5b1c0f4e-7d1e-4a55-9a52-1f6f3f1c2a10',
      kind: 'offer',
      state: 'waiting',
      fields: {
        name: 'Spring',
        pageWords: 'Book a job over {minimum}.',
        whatsappWords: 'Hi Handy, the offer',
        startDay: '2027-03-01',
        endDay: '2027-03-21',
      },
      reason: {
        figures: [
          {
            source: 'paid_jobs_by_offer',
            label: 'Paid jobs',
            value: 1,
            jobIds: ['5b1c0f4e-7d1e-4a55-9a52-1f6f3f1c2a11'],
          },
        ],
      },
      createdAt: '2026-10-05T07:00:00.000Z',
      lapsesAt: '2026-10-19T07:00:00.000Z',
      edited: false,
    });
    expect(page.gift).toBeNull();
  });
});
