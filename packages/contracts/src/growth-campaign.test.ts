/**
 * Intent: HAO-2130's ad-scan-brief part, acceptance 3 (the growth content checks hold on a campaign brief).
 * No AI words, no hourly or day rates, no invented review or figure, no customer photo, and a price only from
 * a live offer. A fixed labelled set of 20 drafts is run through the checks: each refusal is caught by the
 * check named for it, and the clean drafts are let through.
 */
import { describe, expect, it } from 'vitest';
import {
  checkGrowthDraft,
  GROWTH_TRADES,
  type CampaignDraftFields,
  type GrowthCheck,
  type GrowthCoverage,
} from './growth-drafts';
import { DEFAULT_SERVICE_AREAS } from './settings';

const coverage: GrowthCoverage = {
  areas: DEFAULT_SERVICE_AREAS,
  coversTrade: (trade) => GROWTH_TRADES.includes(trade) && trade !== 'fencing',
};

type Angle = CampaignDraftFields['angles'][number];
const paid: Angle = {
  source: 'paid_jobs_by_trade',
  trade: 'shelving',
  headline: 'Shelves that stay up',
  lines: ['Tell us where they go.', 'A vetted handyman puts them up.'],
  photo: 'job-shelf.webp',
};
const room: Angle = {
  source: 'diary_room',
  trade: 'guttering',
  headline: 'Gutters cleared',
  lines: ['Free days this month.', 'Book a visit that suits you.'],
  photo: 'pain-gutter-broken.webp',
};
const offer: Angle = {
  source: 'live_offer',
  trade: null,
  headline: 'One small job on us',
  lines: ['Book a job over {minimum}.', 'The small job is on us.'],
  photo: 'job-shelf.webp',
};
const brief = (...angles: Angle[]) => ({
  kind: 'campaign' as const,
  fields: { month: '2027-02', angles: angles.length ? angles : [paid, room, offer] },
});
/** `angle` with some words or fields replaced. */
const with_ = (angle: Angle, patch: Partial<Angle>): Angle => ({ ...angle, ...patch });
const words = (angle: Angle, headline: string, line1 = angle.lines[0], line2 = angle.lines[1]): Angle =>
  with_(angle, { headline, lines: [line1, line2] });

/** Each draft with the checks that must refuse it, typed by hand from what is wrong with it. */
const LABELLED: { name: string; draft: unknown; refused: GrowthCheck[] }[] = [
  { name: 'clean: the three angles as drafted', draft: brief(), refused: [] },
  {
    name: 'clean: a second trade pair with the offer',
    draft: brief(
      words(paid, 'Tired of sticking doors?', 'We ease and rehang them.', 'Tidy finish, every time.'),
      with_(room, { trade: 'carpentry', photo: 'job-kitchen.webp' }),
      offer,
    ),
    refused: [],
  },
  {
    name: 'clean: three trade angles and no offer',
    draft: brief(
      paid,
      room,
      with_(paid, { source: 'diary_room', trade: 'flooring', photo: 'work-sander.webp' }),
    ),
    refused: [],
  },
  {
    name: 'a typed price on a trade angle',
    draft: brief(words(paid, 'Shelves from £40'), room, offer),
    refused: ['typed_figure'],
  },
  {
    name: 'an hourly rate',
    draft: brief(words(paid, 'Shelves', 'Our handyman is paid by the hour.'), room, offer),
    refused: ['typed_figure'],
  },
  {
    name: 'a day rate',
    draft: brief(paid, words(room, 'Gutters', 'Book our day rate.'), offer),
    refused: ['typed_figure'],
  },
  {
    name: 'a half-price promise',
    draft: brief(paid, room, words(offer, 'Half price this month')),
    refused: ['typed_figure'],
  },
  {
    name: 'a star rating nobody gave',
    draft: brief(words(paid, 'Rated five stars by customers'), room, offer),
    refused: ['invented_review'],
  },
  {
    name: 'a review count',
    draft: brief(paid, words(room, 'Gutters', 'Read our many reviews.'), offer),
    refused: ['invented_review'],
  },
  {
    name: 'trusted by local families',
    draft: brief(paid, room, words(offer, 'Trusted by local families')),
    refused: ['invented_review'],
  },
  {
    name: 'the writer named as AI',
    draft: brief(words(paid, 'Shelves', 'Written by AI for you.'), room, offer),
    refused: ['ai_word'],
  },
  {
    name: 'an algorithm picks the handyman',
    draft: brief(paid, words(room, 'Gutters', 'Our algorithm finds your handyman.'), offer),
    refused: ['ai_word'],
  },
  {
    name: 'a price on an angle that is not the live offer',
    draft: brief(words(paid, 'Shelves', 'Jobs over {minimum} get a gift.'), room, offer),
    refused: ['price_without_offer'],
  },
  {
    name: 'a placeholder the code does not fill',
    draft: brief(paid, room, words(offer, 'One small job on us', 'Book over {price}.')),
    refused: ['unknown_token'],
  },
  {
    name: "a customer's photo",
    draft: brief(with_(paid, { photo: 'customer-shelf-42.jpg' }), room, offer),
    refused: ['customer_photo'],
  },
  {
    name: 'gas work',
    draft: brief(paid, words(room, 'Boiler repairs', 'Book a visit.'), offer),
    refused: ['gas_work'],
  },
  {
    name: 'several trades in one offer of work',
    draft: brief(words(paid, 'Plumbing and tiling together'), room, offer),
    refused: ['multi_trade'],
  },
  {
    name: 'a town the business does not cover',
    draft: brief(paid, words(room, 'Gutters', 'Available in Leeds this month.'), offer),
    refused: ['place_not_covered'],
  },
  {
    name: 'a trade the business does not cover',
    draft: brief(
      with_(paid, { trade: 'fencing', headline: 'Fences mended', photo: 'job-shelf.webp' }),
      room,
      offer,
    ),
    refused: ['trade_not_covered'],
  },
  {
    name: 'two angles on the same figure',
    draft: brief(paid, with_(paid, { headline: 'Shelves again' }), offer),
    refused: ['shape'],
  },
];

describe('the campaign brief content checks', () => {
  it('holds a labelled set of 20 drafts: each refusal is caught by the check named for it, and the clean ones pass', () => {
    expect(LABELLED).toHaveLength(20);
    const found = LABELLED.map(({ name, draft }) => ({
      name,
      refused: [...new Set(checkGrowthDraft(draft, coverage).map((p) => p.check))].sort(),
    }));
    expect(found).toEqual(LABELLED.map(({ name, refused }) => ({ name, refused: [...refused].sort() })));
  });

  it('names the field that broke a check, so the founder can find it', () => {
    const [problem] = checkGrowthDraft(brief(words(paid, 'Shelves from £40'), room, offer), coverage);
    expect(problem?.message).toBe('angle 1 headline types a figure or a rate; an ad carries none');
  });

  it('refuses a brief with other than three angles', () => {
    expect(checkGrowthDraft(brief(paid, room), coverage).map((p) => p.check)).toEqual(['shape']);
  });
});
