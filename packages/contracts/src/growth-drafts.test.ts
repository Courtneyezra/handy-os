/**
 * Intent: HAO-1300's growth-drafts part. The content checks refuse a draft that types a figure or a
 * rate, names AI, is about gas or several trades, or is for a place or trade the business does not
 * cover; a figure enters only as a token the code fills.
 */
import { describe, expect, it } from 'vitest';
import {
  checkGrowthDraft,
  composePageFields,
  GROWTH_TRADE_JOBS,
  GROWTH_TRADE_NOTES,
  fillOfferWords,
  genericOfferFields,
  GROWTH_TRADES,
  OFFER_NAME_WORDS,
  offerNameProblem,
  GrowthFigure,
  type GrowthCoverage,
  type GrowthDraftInput,
} from './growth-drafts';
import { DEFAULT_SERVICE_AREAS } from './settings';
import { roleGrants } from './roles';

const coverage: GrowthCoverage = {
  areas: DEFAULT_SERVICE_AREAS,
  coversTrade: (trade) => GROWTH_TRADES.includes(trade),
};

// Well over the thin-content bar of its own words, as a page the Handy agent drafts is.
const SHELF_SECTIONS = [
  {
    heading: 'How a shelf visit goes',
    body: 'We start by looking at the wall you have, because the fixing that suits plasterboard is not the one that suits brick or old lath and plaster. We find the studs or the solid parts, mark the line with a spirit level, and check for cables and pipes before a drill touches the surface. Then we fix the brackets, hang the shelf, load it a little to be sure, and clear away every scrap of dust before we leave.',
  },
  {
    heading: 'What we need from you',
    body: 'A photo of the wall and the shelf or the brackets you bought is enough for us to give you a fixed price. If you have not bought anything yet, tell us what you want to put on the shelf, because books, plants and a television ask different things of a fixing. We will suggest the right brackets and bring them with us, so you do not have to guess.',
  },
  {
    heading: 'Why a straight shelf matters',
    body: 'A shelf that leans looks careless, and one that is fixed badly can pull out of the wall under its own load. Doing the job properly once costs less than patching a ruined wall later. Our handymen are vetted before they work in your home, they arrive in the window they gave you, and they send photos of the finished job so you can see it is level and secure.',
  },
  {
    heading: 'Several jobs in one visit',
    body: 'Many people have a small list waiting: a mirror to hang, a curtain pole to put up, a loose handle, a picture ledge in the hall. Tell us about each one when you ask for the price and we will usually deal with them on the same visit, which saves the cost of coming back.',
  },
];
const SHELF_FAQ = [
  {
    q: 'Do you bring fixings for the wall I have?',
    a: 'Yes. We carry plugs, anchors and screws for plasterboard, brick, block and timber, and we choose the right one once we have seen the wall.',
  },
  { q: 'Can you put up several shelves in one visit?', a: 'Yes, and we price the whole visit together.' },
  { q: 'Who does the work?', a: 'A vetted handyman from {brand}, covered by {guarantee}.' },
];

const page = (patch: Record<string, unknown> = {}): GrowthDraftInput => ({
  kind: 'page',
  fields: {
    pageKind: 'trade_suburb',
    trade: 'shelving',
    city: 'Nottingham',
    suburb: 'Beeston',
    title: 'Shelf fitting in Beeston',
    metaDescription: 'Shelves put up straight and fixed to the wall properly, with {insuredAmount} cover.',
    intro: 'We put up shelves in Beeston homes, with the right fixings for the wall.',
    benefits: ['Fixings chosen for your wall', 'Tidy finish', 'Covered by {guarantee}'],
    sections: SHELF_SECTIONS,
    faq: SHELF_FAQ,
    ...patch,
  },
});

const offer = (patch: Record<string, unknown> = {}): GrowthDraftInput => ({
  kind: 'offer',
  fields: {
    name: 'Spring tidy-up',
    pageWords: 'Book a job over {minimum} and get one small job on us.',
    whatsappWords: 'Hi Handy, I would like the spring offer',
    startDay: '2027-03-01',
    endDay: '2027-03-21',
    snow: false,
    ...patch,
  },
});

const checks = (draft: unknown) => checkGrowthDraft(draft, coverage).map((p) => p.check);

describe('the growth content checks', () => {
  it('pass a page and an offer that use only tokens for their figures', () => {
    expect(checks(page())).toEqual([]);
    expect(checks(offer())).toEqual([]);
  });

  it.each([
    ['a typed £89', { intro: 'Shelves from £89 in Beeston.' }, 'typed_figure'],
    ['a percentage', { intro: 'Save 10% on shelves in Beeston.' }, 'typed_figure'],
    ['the word hourly', { intro: 'Our hourly shelf service in Beeston.' }, 'typed_figure'],
    ['a day rate', { intro: 'A day rate for shelf work in Beeston.' }, 'typed_figure'],
    ['a typed guarantee length', { intro: 'A 90 day guarantee on shelves.' }, 'typed_figure'],
    ['the word AI', { intro: 'Our AI plans your shelves.' }, 'ai_word'],
    ['the word chatbot', { intro: 'Ask our chatbot about shelves.' }, 'ai_word'],
    ['GPT', { intro: 'Written with ChatGPT for Beeston.' }, 'ai_word'],
    ['a spelled-out guarantee length', { intro: 'A ten-year guarantee on shelves.' }, 'typed_figure'],
    ['a spelled-out period', { intro: 'Done within twenty four hours.' }, 'typed_figure'],
    ['complete bathroom refits', { intro: 'Complete bathroom refits in Beeston.' }, 'multi_trade'],
    ['a kitchen refit', { intro: 'We refit your kitchen.' }, 'multi_trade'],
    [
      'a spelled-out guarantee of fourteen years',
      { intro: 'A fourteen-year guarantee on shelves.' },
      'typed_figure',
    ],
    ['LPG work', { intro: 'LPG hob installation in Beeston.' }, 'gas_work'],
    [
      'two trades in one sentence',
      { intro: 'We can plumb and wire your new bathroom as one job.' },
      'multi_trade',
    ],
    ['a fourteen business day guarantee', { intro: 'A fourteen business day guarantee.' }, 'typed_figure'],
    [
      'plumbing and wiring offered together',
      { intro: 'Plumbing and wiring, sorted together.' },
      'multi_trade',
    ],
    ['a bathroom upgrade', { intro: 'Upgrade your bathroom with us.' }, 'multi_trade'],
    ['gas work', { intro: 'We also service your gas boiler.' }, 'gas_work'],
    ['a multi-trade project', { intro: 'A full renovation, project managed across trades.' }, 'multi_trade'],
    ['a token the code does not fill', { intro: 'Shelves from {price} in Beeston.' }, 'unknown_token'],
    [
      'a place outside the service area',
      { city: 'Leeds', suburb: null, pageKind: 'trade_city' },
      'place_not_covered',
    ],
    ['a suburb outside its city', { suburb: 'Mickleover' }, 'place_not_covered'],
    [
      'a whole query as the city',
      { city: 'Nottingham and Leeds', suburb: null, pageKind: 'trade_city' },
      'place_not_covered',
    ],
    ['words after the suburb', { suburb: 'Beeston AI' }, 'place_not_covered'],
    ['a trade the business does not cover', { trade: 'gas_engineer' }, 'trade_not_covered'],
    ['two trades in one page', { trade: 'shelving and painting' }, 'multi_trade'],
  ])('refuse %s', (_name, patch, check) => {
    expect(checks(page(patch))).toContain(check);
  });

  it('refuse a page too thin to be indexed, on its own words, and a {minimum} no page fills', () => {
    const thin = checkGrowthDraft(
      page({ sections: [{ heading: 'How a visit goes', body: 'We measure, mark and fix.' }] }),
      coverage,
    );
    expect(thin.map((p) => p.check)).toEqual(['thin_content', 'thin_content']);
    expect(thin[0]!.message).toMatch(/^the page says \d+ words of its own; a page needs 250/);
    // Padding is not depth: one word repeated counts as many words but few different ones.
    const base = (page() as Extract<GrowthDraftInput, { kind: 'page' }>).fields;
    const repeated = checkGrowthDraft(
      page({
        intro: 'tap',
        benefits: base.benefits.map(() => 'tap'),
        faq: base.faq.map(() => ({ q: 'tap', a: 'tap' })),
        sections: [
          { heading: 'tap', body: 'tap '.repeat(250) },
          { heading: 'tap', body: 'tap '.repeat(250) },
        ],
      }),
      coverage,
    );
    expect(repeated.map((p) => p.message)).toEqual([
      expect.stringMatching(/^the page uses \d+ different words/),
    ]);
    // Punctuation on its own is no word.
    const dashes = checkGrowthDraft(
      page({ sections: [{ heading: 'Short', body: '- '.repeat(600) }], intro: 'Short.' }),
      coverage,
    );
    expect(dashes.map((p) => p.message)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^the page says \d+ words of its own/)]),
    );
    expect(checks(page({ intro: 'Shelves in Beeston from {minimum}.' }))).toContain('unknown_token');
  });

  it('refuse a page for a city the website has no pages for, or whose address cannot be written', () => {
    const elsewhere: GrowthCoverage = {
      ...coverage,
      areas: [{ name: 'Leicester', places: ['Oadby'] }],
    };
    const problems = checkGrowthDraft(
      page({ city: 'Leicester', suburb: 'Oadby', pageKind: 'trade_suburb' }),
      elsewhere,
    );
    expect(problems.map((p) => p.message)).toContain('Leicester is not a city the website has pages for');
    expect(checks(page({ trade: '***' }))).toContain('shape');
  });

  it('refuse an offer that types a pound sign, names AI, or ends before it starts', () => {
    expect(checks(offer({ pageWords: 'Book over £150 and get a job on us.' }))).toContain('typed_figure');
    expect(checks(offer({ name: 'AI spring offer' }))).toContain('ai_word');
    expect(checks(offer({ startDay: '2027-03-21', endDay: '2027-03-01' }))).toContain('dates');
  });

  it('let an offer’s words carry {minimum} alone, and fill it from the gift’s minimum spend', () => {
    expect(checks(offer({ pageWords: 'Book a job over {minimum} and get one small job on us.' }))).toEqual(
      [],
    );
    expect(checks(offer({ pageWords: 'One job on us, backed by {guarantee}.' }))).toContain('unknown_token');
    expect(checks(offer({ whatsappWords: 'Hi Handy, I want the offer in {city}' }))).toContain(
      'unknown_token',
    );
    expect(fillOfferWords('Over {minimum} or {minimum}.', { minQuotePence: 15_050 })).toBe(
      'Over £150.50 or £150.50.',
    );
    expect(fillOfferWords('Over {minimum}.', { minQuotePence: 10_000 })).toBe('Over £100.');
  });

  it('pass ordinary single-trade repairs that name a kitchen or a bathroom', () => {
    expect(checks(page({ intro: 'We fix a dripping kitchen tap and a loose bathroom shelf.' }))).toEqual([]);
  });

  it('refuse an offer whose words promise a place or a trade the business does not cover', () => {
    expect(checks(offer({ pageWords: 'Available in Leeds only, with {minimum} off.' }))).toContain(
      'place_not_covered',
    );
    const none: GrowthCoverage = { ...coverage, coversTrade: () => false };
    expect(
      checkGrowthDraft(offer({ pageWords: 'Free shelving with a job over {minimum}.' }), none).map(
        (p) => p.check,
      ),
    ).toContain('trade_not_covered');
    expect(checks(offer({ pageWords: 'Free shelving in Nottingham with a job over {minimum}.' }))).toEqual(
      [],
    );
  });

  it('refuse an offer that targets a place the business cannot resolve, in any case, or a trade nobody holds', () => {
    for (const words of [
      'Available in leeds only, over {minimum}.',
      'Only in Narnia, over {minimum}.',
      'Serving Leeds homes, over {minimum}.',
      'Available in Nottingham and Mansfield, over {minimum}.',
      'Available in Nottingham, Beeston, Mansfield.',
      'Available in Nottingham and mansfield.',
      'Available in Nottingham, including Mansfield.',
      'Available in Nottingham as well as Mansfield.',
      'AVAILABLE IN NOTTINGHAM AS WELL AS MANSFIELD',
      'Available in Nottingham AND Mansfield.',
      'Available in Nottingham, mansfield, over {minimum}.',
    ])
      expect(checks(offer({ pageWords: words }))).toContain('place_not_covered');
    const none: GrowthCoverage = { ...coverage, coversTrade: () => false };
    expect(
      checkGrowthDraft(offer({ pageWords: 'Book an electrician, over {minimum}.' }), none).map(
        (p) => p.check,
      ),
    ).toContain('trade_not_covered');
    for (const words of [
      'Available in Nottingham, over {minimum}.',
      'Serving Beeston homes, over {minimum}.',
      'Available in March and April, over {minimum}.',
      'Serving Beeston.',
      'Available in Nottingham and Beeston only, over {minimum}.',
      'Available in nottingham, with a booking.',
      'Available in Nottingham, including Beeston.',
      'Available in Nottingham as well as Beeston.',
      'AVAILABLE IN NOTTINGHAM AS WELL AS BEESTON',
      'Available in Nottingham and Beeston, over {minimum}.',
    ])
      expect(checks(offer({ pageWords: words }))).toEqual([]);
  });

  it('refuse a written discount and a trade claim on a page nobody cleared holds, and pass aliases of one trade', () => {
    for (const words of [
      'Save half on labour.',
      'Half price on the first job.',
      'Buy one get one free.',
      'Buy one, get one free.',
    ])
      expect(checks(offer({ pageWords: words }))).toContain('typed_figure');
    const noElectrics: GrowthCoverage = { ...coverage, coversTrade: (t) => t !== 'electrical' };
    expect(
      checkGrowthDraft(page({ intro: 'Shelves up today. Book an electrician too.' }), noElectrics).map(
        (p) => p.check,
      ),
    ).toContain('trade_not_covered');
    expect(
      checks(page({ trade: 'painting', intro: 'Painting and decorating, plus plumbing for Beeston homes.' })),
    ).toContain('multi_trade');
    expect(
      checks(page({ trade: 'painting', intro: 'Painting with electrical sockets masked, and tidy edges.' })),
    ).toEqual([]);
    expect(
      checks(page({ trade: 'painting', intro: 'Painting and decorating, with plumbing included.' })),
    ).toContain('multi_trade');
    expect(checks(page({ trade: 'painting', intro: 'Painting and decorating for Beeston homes.' }))).toEqual(
      [],
    );
  });

  it('pass ordinary single-trade copy that mentions other trades’ things', () => {
    expect(
      checks(page({ intro: 'We protect painted walls and electrical sockets while fitting shelves.' })),
    ).toEqual([]);
  });

  it('keep a job id as one lower-case spelling', () => {
    const job = '5B1C0F4E-7D1E-4A55-9A52-1F6F3F1C2A10';
    const parsed = GrowthFigure.parse({
      source: 'paid_jobs_by_page',
      label: 'Paid',
      value: 1,
      jobIds: [job],
    });
    expect(parsed.jobIds).toEqual([job.toLowerCase()]);
  });

  it('keep a single-trade page with a token guarantee valid', () => {
    expect(checks(page({ intro: 'We put up shelves, backed by {guarantee}.' }))).toEqual([]);
  });

  it('refuse an offer with a day that does not exist', () => {
    expect(checks(offer({ startDay: '2027-02-30', endDay: '2027-03-01' }))).toEqual(['shape']);
  });

  it('refuse a trade no cleared handyman holds, though the trade is on the list', () => {
    const none: GrowthCoverage = { ...coverage, coversTrade: () => false };
    expect(checkGrowthDraft(page(), none).map((p) => p.check)).toEqual(['trade_not_covered']);
  });

  it('hold a figure to the jobs it counts', () => {
    const job = '5b1c0f4e-7d1e-4a55-9a52-1f6f3f1c2a10';
    const figure = { source: 'paid_jobs_by_page', label: 'Paid jobs', value: 1, jobIds: [job] };
    expect(GrowthFigure.safeParse(figure).success).toBe(true);
    expect(GrowthFigure.safeParse({ ...figure, value: 4 }).success).toBe(false);
    const fiftyOne = Array.from(
      { length: 51 },
      (_, i) => `5b1c0f4e-7d1e-4a55-9a52-${String(i).padStart(12, '0')}`,
    );
    expect(GrowthFigure.safeParse({ ...figure, value: 51, jobIds: fiftyOne }).success).toBe(true);
    expect(GrowthFigure.safeParse({ ...figure, value: 51, jobIds: fiftyOne.slice(0, 50) }).success).toBe(
      false,
    );
    expect(GrowthFigure.safeParse({ ...figure, jobIds: [] }).success).toBe(false);
    expect(GrowthFigure.safeParse({ ...figure, value: 2, jobIds: [job, job] }).success).toBe(false);
    expect(
      GrowthFigure.safeParse({ source: 'search_console', label: 'Searches', value: 40, jobIds: [] }).success,
    ).toBe(true);
    expect(
      GrowthFigure.safeParse({ source: 'search_console', label: 'Searches', value: 1, jobIds: [job] })
        .success,
    ).toBe(false);
  });

  it('refuse a draft whose fields are not the closed shape of its kind', () => {
    expect(checks({ kind: 'offer', fields: { ...offer().fields, gift: { minQuotePence: 1 } } })).toEqual([
      'shape',
    ]);
    expect(checks({ kind: 'page', fields: { title: 'Only a title' } })).toContain('shape');
  });
});

describe('a page bound to its own trade and area', () => {
  it('refuses words that name another covered place or trade, and passes the chosen ones', () => {
    const bound: GrowthCoverage = {
      areas: [{ name: 'Nottingham', places: ['Beeston'] }],
      coversTrade: (trade) => trade === 'shelving',
      withoutRoom: ['Derby', 'Mickleover'],
    };
    const against = (draft: GrowthDraftInput) => checkGrowthDraft(draft, bound).map((p) => p.check);
    expect(against(page())).toEqual([]);
    expect(against(page({ intro: 'We put up shelves in Beeston and in Derby homes.' }))).toContain(
      'place_not_covered',
    );
    expect(
      against(page({ benefits: ['Fixings for your wall', 'Quick visits to mickleover', 'Tidy'] })),
    ).toContain('place_not_covered');
    expect(against(page({ intro: 'We put up shelves and fit your tiling in Beeston.' }))).toContain(
      'trade_not_covered',
    );
  });
});

describe('the offers the agent drafts', () => {
  it('are named from a few plain words and refuse any other name', () => {
    expect(offerNameProblem('Frosty catch-up jobs')).toBeNull();
    expect(offerNameProblem('Another spring offer')).toBeNull();
    for (const name of [
      'Leaky tap fixed',
      'Homes in Derby',
      'Plumbing offer',
      'Free jobs',
      'Winter jobs £40',
      'Spring catch-up jobs for every home in town',
      '',
    ])
      expect(offerNameProblem(name), name).not.toBeNull();
  });

  it('carry code’s words around any allowed name, and those words pass every content check', () => {
    for (const word of OFFER_NAME_WORDS) {
      const fields = genericOfferFields(word, '2027-03-01', '2027-03-14');
      expect(checks({ kind: 'offer', fields }), word).toEqual([]);
    }
    expect(genericOfferFields('Frosty jobs', '2027-03-01', '2027-03-14')).toEqual({
      name: 'Frosty jobs',
      pageWords: 'Frosty jobs: book a job over {minimum} and get one small job on us.',
      whatsappWords: 'Hi Handy, I would like the Frosty jobs offer',
      startDay: '2027-03-01',
      endDay: '2027-03-14',
      snow: false,
    });
  });
});

describe('growth.approve', () => {
  it('is held by the owner alone', () => {
    expect(
      (['owner', 'admin', 'operator', 'contractor', 'customer', 'landlord', 'tenant'] as const).filter(
        (role) => roleGrants(role, 'growth.approve'),
      ),
    ).toEqual(['owner']);
  });
  it('composes a page from reviewed work that passes every check when only its trade is covered', () => {
    const refused: string[] = [];
    for (const trade of GROWTH_TRADES) {
      const jobs = GROWTH_TRADE_JOBS[trade];
      expect(jobs, `${trade} has reviewed work`).toHaveLength(3);
      expect(GROWTH_TRADE_NOTES[trade], `${trade} has a reviewed note`).toBeTruthy();
      const fields = composePageFields(trade, 'Nottingham', [jobs![1]!]);
      const only: GrowthCoverage = { ...coverage, coversTrade: (t) => t === trade };
      refused.push(
        ...new Set(checkGrowthDraft({ kind: 'page', fields }, only).map((p) => `${trade}: ${p.check}`)),
      );
    }
    expect(refused).toEqual([]);
  });

  it('composes no page from words that are not reviewed work of the trade', () => {
    expect(composePageFields('plumbing', 'Nottingham', ['We fix leaky taps for £20'])).toBeNull();
    expect(composePageFields('plumbing', 'Nottingham', [GROWTH_TRADE_JOBS.shelving![0]!])).toBeNull();
  });
  it('promises no work the desk turns down (rule K6): no installation, new wiring, gas, roofing or structure, and electrical and appliance work only as a like-for-like swap', () => {
    const turnedDown =
      /\b(?:install\w*|wiring|rewir\w*|circuits?|gas|boilers?|asbestos|structural|loft|extension)\b/i;
    const roofs = /\broofs?\b/i;
    for (const trade of GROWTH_TRADES)
      for (const job of GROWTH_TRADE_JOBS[trade] ?? []) {
        expect(job, `${trade}: ${job}`).not.toMatch(turnedDown);
        if (trade !== 'roofing') expect(job, `${trade}: ${job}`).not.toMatch(roofs);
      }
    for (const trade of ['electrical', 'appliances'])
      for (const job of GROWTH_TRADE_JOBS[trade]!)
        expect(job).toMatch(/^(?:replacing|swapping) .* like for like$/);
    const electrical = JSON.stringify(
      composePageFields('electrical', 'Nottingham', [GROWTH_TRADE_JOBS.electrical![0]!]),
    );
    expect(electrical).not.toMatch(/new (?:wiring|circuit|socket)|fitting a doorbell/i);
  });
  it('promises no disposal on a page for any trade but waste removal, which is its own quoted category', () => {
    const disposal = /\b(?:away|dispos\w*|rubbish|waste|packaging|offcuts?|skips?|haul\w*|carried out)\b/i;
    for (const trade of GROWTH_TRADES) {
      const fields = composePageFields(trade, 'Nottingham', [GROWTH_TRADE_JOBS[trade]![0]!]);
      const text = JSON.stringify(fields);
      if (trade === 'waste_removal') expect(text).toMatch(disposal);
      else expect(text, trade).not.toMatch(disposal);
    }
  });
});
