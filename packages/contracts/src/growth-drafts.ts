/**
 * The growth drafts (HAO-1300, the growth skill plan): the pages and offers the Handy agent
 * drafts for the founder's yes. A draft waits in `growth_drafts` with the figures that chose it and
 * the jobs behind each; nothing reaches a customer until the founder approves it, and nothing in
 * this file drafts or publishes.
 *
 * The content checks here run on every save, the founder's edits included. A figure enters a page
 * or an offer only as a token the code fills, so a draft can never say a price, a rate, a guarantee
 * length or an insured sum the business has not stated; the words never say the writer is a machine;
 * and a draft is for one trade and one place the business covers, never gas work.
 *
 * Pure: the service that saves, approves and lapses drafts is in @handy-os/orchestration (`growth-drafts.ts`);
 * the founder's verdicts are read back per draft with `readGrowthDecisions` (@handy-os/desk), which feeds
 * nothing to the autonomy ladder.
 */
import { z } from 'zod';
import type { ApiRoute } from './api';
import { GrowthMapsRank } from './maps-rank';
import { OfferGift, offerPounds } from './offers';
import { TregStop, TregStopsShown } from './treg';
import { pageBodyLinks, pageTargetProblem } from './page-path';
import { PageIndexingNews } from './page-indexing';
import { HANDYMAN_SKILLS } from './vocabulary';

export const GROWTH_DRAFT_KINDS = ['page', 'offer', 'campaign'] as const;
export type GrowthDraftKind = (typeof GROWTH_DRAFT_KINDS)[number];

/** `changed` is a draft the founder edited and then approved; it is recorded as edited. */
export const GROWTH_DRAFT_STATES = ['waiting', 'approved', 'changed', 'rejected', 'lapsed'] as const;
export type GrowthDraftState = (typeof GROWTH_DRAFT_STATES)[number];

/** How many drafts wait for the founder at once. */
export const MAX_WAITING_GROWTH_DRAFTS = 3;
/** A draft nobody has answered for this many days lapses. */
export const GROWTH_DRAFT_LAPSE_DAYS = 14;

/** The only figures a draft may carry: the code fills each from the business's own facts. */
export const GROWTH_FIGURE_TOKENS = ['insuredAmount', 'guarantee', 'minimum'] as const;
/** Tokens the page renderer fills that are names, not figures. */
export const GROWTH_NAME_TOKENS = ['service', 'place', 'city', 'brand'] as const;

const id = z.uuid();
/** A job id as it is stored and compared: lower case, whatever spelling it arrived in. */
const jobId = z.uuid().transform((value) => value.toLowerCase());
const day = z.iso.date();
const words = (max: number, min = 1) => z.string().trim().min(min).max(max);

// ---------------------------------------------------------------- the draft's fields

/** A trade in a city or in one suburb of it, in the fields the code-built pages use. */
export const PageDraftFields = z.strictObject({
  pageKind: z.enum(['trade_city', 'trade_suburb']),
  /** One trade, as the matcher names it (`HANDYMAN_SKILLS`). */
  trade: words(40),
  /** An area of `area.coverage`. */
  city: words(60),
  /** A place inside that area; present exactly on a suburb page. */
  suburb: words(60).nullable(),
  title: words(70),
  metaDescription: words(170),
  intro: words(800),
  benefits: z.array(words(200)).min(3).max(6),
  sections: z
    .array(z.strictObject({ heading: words(80), body: words(1200) }))
    .min(1)
    .max(6),
  faq: z
    .array(z.strictObject({ q: words(140), a: words(600) }))
    .min(3)
    .max(5),
});
export type PageDraftFields = z.infer<typeof PageDraftFields>;

/** Words and dates only: the gift's terms are copied by code from the last approved offer. */
export const OfferDraftFields = z.strictObject({
  name: words(60),
  pageWords: words(200),
  whatsappWords: words(200, 8),
  startDay: day,
  endDay: day,
  /** Whether the website falls snow while it is live; a drafts stored before it existed has none. */
  snow: z.boolean().default(false),
});
export type OfferDraftFields = z.infer<typeof OfferDraftFields>;

/**
 * An offer draft's fields as a read carries them: without `snow`, which the read adds beside them. A
 * browser from before snow parses these fields strictly and would reject a draft that held it.
 */
export const OfferDraftViewFields = OfferDraftFields.omit({ snow: true });
export type OfferDraftViewFields = z.infer<typeof OfferDraftViewFields>;

/** What a month's campaign brief may be built on: a trade's paid jobs, a trade's room in the diary, or the live offer. */
export const CAMPAIGN_ANGLE_SOURCES = ['paid_jobs_by_trade', 'diary_room', 'live_offer'] as const;
export type CampaignAngleSource = (typeof CAMPAIGN_ANGLE_SOURCES)[number];
/** A brief has this many angles, each of its own source and trade. */
export const CAMPAIGN_ANGLES = 3;

/**
 * The photos of Handy's own website a brief may use, by file in the website's landing images: work Handy's
 * handymen did for the website, never a customer's. The brief names a file, so a customer's photo cannot enter it.
 */
export const CAMPAIGN_PHOTOS: Readonly<Record<string, string>> = {
  'job-shelf.webp': 'a shelf put up',
  'job-blinds.webp': 'blinds fitted',
  'job-kitchen.webp': 'a kitchen repair',
  'work-sander.webp': 'a floor being sanded',
  'pain-gutter-broken.webp': 'a broken gutter',
  'pain-mould.webp': 'mould on a wall',
};
/** The photo each trade's angle is shown with; the rest, and the live offer, use the first. */
export const CAMPAIGN_TRADE_PHOTO: Readonly<Record<string, string>> = {
  shelving: 'job-shelf.webp',
  curtain_blinds: 'job-blinds.webp',
  kitchen_fitting: 'job-kitchen.webp',
  flooring: 'work-sander.webp',
  guttering: 'pain-gutter-broken.webp',
  silicone_sealant: 'pain-mould.webp',
};
export const campaignPhotoFor = (trade: string | null): string =>
  (trade && CAMPAIGN_TRADE_PHOTO[trade]) || 'job-shelf.webp';

/** One angle of a campaign brief: what it rests on, its headline and its two lines of ad words, and a photo. */
export const CampaignAngle = z.strictObject({
  source: z.enum(CAMPAIGN_ANGLE_SOURCES),
  /** The trade the angle is for; null on the live-offer angle, which names none. */
  trade: words(40).nullable(),
  headline: words(40),
  lines: z.tuple([words(90), words(90)]),
  /** A file of `CAMPAIGN_PHOTOS`; the check refuses any other. */
  photo: words(80),
});
export type CampaignAngle = z.infer<typeof CampaignAngle>;

/** A monthly campaign brief for the founder: three angles. It drafts; a campaign goes live only by the founder's hand. */
export const CampaignDraftFields = z
  .strictObject({
    month: z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/),
    angles: z.array(CampaignAngle).length(CAMPAIGN_ANGLES),
  })
  .superRefine((fields, ctx) => {
    const seen = new Set<string>();
    for (const [i, angle] of fields.angles.entries()) {
      if ((angle.source === 'live_offer') !== (angle.trade === null))
        ctx.addIssue({
          code: 'custom',
          path: ['angles', i, 'trade'],
          message: 'the live-offer angle names no trade and every other angle names one',
        });
      const key = `${angle.source}\u0000${angle.trade}`;
      if (seen.has(key))
        ctx.addIssue({ code: 'custom', path: ['angles', i], message: 'two angles rest on the same figure' });
      seen.add(key);
    }
  });
export type CampaignDraftFields = z.infer<typeof CampaignDraftFields>;

export const GrowthDraftInput = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('page'), fields: PageDraftFields }),
  z.strictObject({ kind: z.literal('offer'), fields: OfferDraftFields }),
  z.strictObject({ kind: z.literal('campaign'), fields: CampaignDraftFields }),
]);
export type GrowthDraftInput = z.infer<typeof GrowthDraftInput>;

// ---------------------------------------------------------------- the reason

/** What a figure was read from. */
export const GROWTH_FIGURE_SOURCES = [
  'paid_jobs_by_page',
  'paid_jobs_by_campaign',
  'page_test',
  'paid_jobs_by_offer',
  'search_console',
  'diary_room',
  'paid_jobs_by_trade',
  'live_offer',
] as const;
export type GrowthFigureSource = (typeof GROWTH_FIGURE_SOURCES)[number];

/** The sources whose figure counts searches or diary room, not jobs. */
export const GROWTH_UNJOBBED_SOURCES: readonly GrowthFigureSource[] = [
  'search_console',
  'diary_room',
  'live_offer',
];

/** One figure that chose the draft, with the jobs behind it. Words here are for the founder alone. */
export const GrowthFigure = z
  .strictObject({
    source: z.enum(GROWTH_FIGURE_SOURCES),
    label: words(80),
    value: z.number().int().min(0),
    jobIds: z.array(jobId),
  })
  .superRefine((figure, ctx) => {
    const counted = GROWTH_UNJOBBED_SOURCES.includes(figure.source);
    // A figure counting jobs lists every job it counts, so each number opens all of its jobs and an
    // erasure finds the draft; one that counts searches or diary room has none, and says so on the panel.
    const expected = counted ? 0 : figure.value;
    if (new Set(figure.jobIds).size !== figure.jobIds.length || figure.jobIds.length !== expected)
      ctx.addIssue({
        code: 'custom',
        path: ['jobIds'],
        message: counted
          ? 'this figure has no jobs behind it'
          : `this figure lists the ${expected} jobs it counts, each once`,
      });
  });
export type GrowthFigure = z.infer<typeof GrowthFigure>;

export const GrowthReason = z.strictObject({ figures: z.array(GrowthFigure).min(1).max(8) });
export type GrowthReason = z.infer<typeof GrowthReason>;

// ---------------------------------------------------------------- the content checks

/** What a page must clear to be indexable. A record clears it when drafted and when approved. */
export const SEO_THIN_CONTENT = {
  minVisibleWords: 250,
  minFaqItems: 3,
  minInternalLinks: 4,
  /** Different words in a page's own text: a repeated word is not depth. */
  minDistinctOwnWords: 100,
} as const;

export const GROWTH_CHECKS = [
  'typed_figure',
  'ai_word',
  'gas_work',
  'multi_trade',
  'unknown_token',
  'place_not_covered',
  'trade_not_covered',
  'dates',
  'thin_content',
  'shape',
  'repeats_rejected',
  'invented_review',
  'customer_photo',
  'price_without_offer',
] as const;
export type GrowthCheck = (typeof GROWTH_CHECKS)[number];

export interface GrowthProblem {
  check: GrowthCheck;
  /** The plain reason the founder reads, naming the field. */
  message: string;
}

const ownWords = (fields: PageDraftFields): string[] =>
  [
    fields.intro,
    ...fields.benefits,
    ...fields.sections.flatMap((s) => [s.heading, s.body]),
    ...fields.faq.flatMap((f) => [f.q, f.a]),
  ]
    .join(' ')
    .split(/\s+/)
    .filter((token) => /[\p{L}\p{N}]/u.test(token));

/** Every word the page says on its own: a token with a letter or a digit counts as one word. */
export const pageOwnWordCount = (fields: PageDraftFields): number => ownWords(fields).length;

/** The thin-content guard on a record's own words: the shared layout does not count toward its depth. */
export function pageThinProblems(fields: PageDraftFields): GrowthProblem[] {
  const problems: GrowthProblem[] = [];
  const words = pageOwnWordCount(fields);
  if (words < SEO_THIN_CONTENT.minVisibleWords)
    problems.push({
      check: 'thin_content',
      message: `the page says ${words} words of its own; a page needs ${SEO_THIN_CONTENT.minVisibleWords} to be indexed`,
    });
  const distinct = new Set(ownWords(fields).map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''))).size;
  if (distinct < SEO_THIN_CONTENT.minDistinctOwnWords)
    problems.push({
      check: 'thin_content',
      message: `the page uses ${distinct} different words; it needs ${SEO_THIN_CONTENT.minDistinctOwnWords}`,
    });
  if (fields.faq.length < SEO_THIN_CONTENT.minFaqItems)
    problems.push({
      check: 'thin_content',
      message: `the page has ${fields.faq.length} questions; it needs ${SEO_THIN_CONTENT.minFaqItems}`,
    });
  const links = new Set(pageBodyLinks(fields)).size;
  if (links < SEO_THIN_CONTENT.minInternalLinks)
    problems.push({
      check: 'thin_content',
      message: `the page links to ${links} of the website's pages; it needs ${SEO_THIN_CONTENT.minInternalLinks}`,
    });
  return problems;
}

/** What the business covers, read from its settings by the caller. */
export interface GrowthCoverage {
  /** The areas of `area.coverage`, each with the places in it. */
  areas: readonly { name: string; places: readonly string[] }[];
  /** Whether somebody cleared to take work today holds the trade, as the welcome gift reads it. */
  coversTrade(trade: string): boolean;
  /**
   * Places the business covers that the words may not name at all: its own places without room on an
   * offer's dates. Named anywhere, with or without a cue, they are refused.
   */
  withoutRoom?: readonly string[];
}

/** The trades a page may be for: every trade a handyman is matched on but `other`, and never gas. */
export const GROWTH_TRADES: readonly string[] = HANDYMAN_SKILLS.filter(
  (trade) => trade !== 'other' && !/gas|boiler/.test(trade),
);

/**
 * The work a page may name for each trade: reviewed, plain descriptions, each inside its own trade. A page's
 * claims about work come only from here, so a page for one trade can never promise another's (the
 * captain's choice on what growth pages may promise). Desk rule K6 turns down gas, asbestos, electrical
 * installation, roofing at height and structural alteration and keeps like-for-like swaps, so electrical and
 * appliance work is worded as a like-for-like swap and no entry is new installation.
 */
export const GROWTH_TRADE_JOBS: Readonly<Record<string, readonly string[]>> = {
  general_fixing: [
    'hanging pictures and mirrors',
    'fixing loose handles and hinges',
    'small repairs around the house',
  ],
  flat_pack: [
    'building wardrobes and chests of drawers',
    'assembling beds and tables',
    'putting together desks and bookcases',
  ],
  tv_mounting: ['mounting a television on the wall', 'hiding cables neatly', 'fitting a bracket to the wall'],
  carpentry: [
    'fitting skirting and architrave',
    'making good damaged woodwork',
    'building simple box frames',
  ],
  plumbing: ['dripping and leaking taps', 'blocked sinks and basins', 'running toilets and cisterns'],
  electrical: [
    'replacing sockets and switches like for like',
    'swapping light fittings like for like',
    'replacing a doorbell like for like',
  ],
  painting: ['painting walls and ceilings', 'gloss on doors and woodwork', 'filling and preparing surfaces'],
  tiling: ['replacing cracked tiles', 'regrouting walls and floors', 'fitting splashbacks'],
  plastering: ['patching holes and cracks', 'skimming small areas of wall', 'repairing ceilings'],
  lock_change: ['changing door locks', 'replacing a broken cylinder', 'fitting a night latch'],
  guttering: ['clearing blocked gutters', 'fixing leaking joints', 'refitting loose brackets'],
  pressure_washing: ['cleaning patios and paths', 'washing driveways', 'cleaning walls and steps'],
  fencing: ['replacing broken panels', 'setting new posts', 'repairing gates'],
  garden_maintenance: ['cutting hedges and lawns', 'clearing beds and borders', 'tidying overgrown gardens'],
  bathroom_fitting: ['replacing a basin or toilet', 'fitting a new shower screen', 'sealing around baths'],
  kitchen_fitting: ['fitting wall and base units', 'replacing worktops', 'hanging cupboard doors'],
  door_fitting: [
    'hanging new internal doors',
    'fitting door handles and latches',
    'trimming doors that stick',
  ],
  flooring: ['laying laminate floors', 'fitting vinyl and carpet', 'repairing loose boards'],
  curtain_blinds: [
    'hanging curtain poles and tracks',
    'fitting roller and venetian blinds',
    'putting up nets',
  ],
  silicone_sealant: [
    'resealing baths and showers',
    'sealing around sinks and worktops',
    'renewing mouldy sealant',
  ],
  shelving: ['putting up shelves', 'fitting floating shelves', 'hanging brackets and rails'],
  furniture_repair: ['mending loose chair joints', 'repairing broken drawers', 'refixing wobbly tables'],
  waste_removal: ['clearing garden waste', 'taking away old furniture', 'removing rubbish after jobs'],
  windows: ['fixing sticking catches', 'replacing broken handles', 'easing stiff frames'],
  appliances: [
    'swapping a washing machine like for like',
    'replacing a dishwasher like for like',
    'swapping a tumble dryer like for like',
  ],
  paving_decking: ['laying paving slabs', 'repairing and treating decking', 'building a small patio'],
  garden_buildings: ['assembling sheds', 'fitting shed doors and hinges', 'repairing summerhouses'],
};

/** The least a composed page carries of what the website's thin-content guard asks of its own words and questions; a test holds it equal to that guard. */
export const SEO_THIN_CONTENT_FLOOR = { minVisibleWords: 250, minFaqItems: 3 } as const;

/**
 * What a visit for each trade involves, in reviewed plain words, so a composed page has its own material beyond
 * the list of work. Each note stays inside the trade's like-for-like and repair work and promises no figure.
 */
export const GROWTH_TRADE_NOTES: Readonly<Record<string, string>> = {
  general_fixing:
    'Most small jobs are done in one visit. Keep a list of everything you want sorted and we will work through it together, so the odd jobs that build up around a home are cleared in a single trip.',
  flat_pack:
    'We read the instructions, check every part is there and build the piece where it will stand. We fix tall furniture safely to the wall where it needs it and leave the area tidy when we finish.',
  tv_mounting:
    'We check the wall first and choose fixings that suit it. The screen is levelled, the bracket is tested with the weight on it, and leads are tidied so the finished wall looks neat.',
  carpentry:
    'We measure twice, cut cleanly and fit each piece snug to the wall or frame. Where wood has been damaged we make it good, so the repair is hard to see once it is finished.',
  plumbing:
    'We find the cause before we fix it, so a leak stays fixed. We stop the water where we need to, replace the worn part, test the repair and leave the area dry and clean.',
  electrical:
    'We swap what is already there for a like for like replacement and test it before we leave. We do not take on new installations, and we will say so plainly if a job needs a different kind of specialist.',
  painting:
    'Good paintwork is mostly preparation. We cover floors and furniture, fill and sand where needed, and finish with even coats and clean edges, then tidy up before we go.',
  tiling:
    'We lift out the damaged pieces, prepare the surface and set new ones level with their neighbours. Grout is finished neatly so the repaired area blends into the rest of the wall or floor.',
  plastering:
    'We cut back loose material, fill and smooth the area, and leave it ready to decorate. Small repairs are blended into the surface around them so the patch does not show.',
  lock_change:
    'We fit a lock that suits your door and keep the keys together for you. After the change we check that the door closes smoothly and the lock turns easily from both sides.',
  guttering:
    'We clear what blocks the flow, check the joints and brackets, and run water through to see it drain properly. Work from ladders is kept to what can be done safely from the ground floor.',
  pressure_washing:
    'We wash surfaces evenly and carefully so they come up clean without being scarred. Plants and doors nearby are protected, and the washed area is left rinsed and tidy.',
  fencing:
    'We make sure each new panel or post is firm and square before we move on. Gates are rehung so they swing freely and latch properly, and the area is left tidy afterwards.',
  garden_maintenance:
    'We cut back, clear and tidy to leave the garden under control. We leave you with a neat outdoor space, ready to enjoy.',
  bathroom_fitting:
    'We swap worn bathroom parts for matching ones and make sure every joint is sealed and tested. We protect the floor, check for leaks before we leave and wipe down once the work is done.',
  kitchen_fitting:
    'We work from your existing layout and fit each unit level and secure. Doors are adjusted so they hang straight and close quietly, and we clear up as we go.',
  door_fitting:
    'We check how the door sits in its frame and adjust until it opens and closes without catching. New fittings are lined up carefully and the finished door feels solid and smooth.',
  flooring:
    'We lay floors over a surface that has been checked and prepared, with the edges finished neatly. Loose boards are refixed so they stop creaking, and the floor is left clean and tidy.',
  curtain_blinds:
    'We fix poles, tracks and blinds level and strong enough to carry their weight. Fittings are chosen to suit the wall or frame, and each one is tested before we leave.',
  silicone_sealant:
    'We remove old and mouldy sealant completely, clean and dry the joint, and apply a fresh, smooth line. We tell you how long to leave it before it gets wet.',
  shelving:
    'We find a firm fixing in the wall, mark the position with a level and put each shelf up straight. Floating shelves are fixed so they carry their load without sagging.',
  furniture_repair:
    'We mend the joint or fitting that has failed and strengthen it so it holds. Pieces are repaired in your home where we can, and handled with care throughout.',
  waste_removal:
    'We load carefully, take the waste away and leave the space clear. Heavy items are carried out without marking floors or walls, and you are left with nothing to dispose of yourself.',
  windows:
    'We ease, adjust and repair the fittings you already have so windows open and close the way they should. Parts are matched to the originals where we can, and everything is tested before we finish.',
  appliances:
    'We swap an appliance for the same kind in the same place, connect it as the old one was and test it runs. We leave the space tidy.',
  paving_decking:
    'We prepare the ground or frame so the surface is level and drains properly. Slabs and boards are laid with even gaps, and decking is treated to protect it from the weather.',
  garden_buildings:
    'We follow the maker instructions and build on a firm, level base. Doors are hung so they close properly, and we make small repairs to keep a garden building dry and sound.',
};

/** A trade's name on a page where its own name would read as a whole-room project, which the checks refuse. */
const PAGE_LABEL: Readonly<Record<string, string>> = {
  bathroom_fitting: 'bathroom repairs',
  kitchen_fitting: 'kitchen repairs',
};

/**
 * A page composed in code for one trade and one area, leading with `lead` (chosen from the trade's reviewed
 * work, in order). Every claim of work is one of those descriptions; null when none of `lead` is one.
 */
export function composePageFields(
  trade: string,
  city: string,
  lead: readonly string[],
): PageDraftFields | null {
  const reviewed = GROWTH_TRADE_JOBS[trade];
  if (!reviewed) return null;
  const chosen = [...new Set(lead.filter((job) => reviewed.includes(job)))];
  if (!chosen.length) return null;
  const jobs = [...chosen, ...reviewed.filter((job) => !chosen.includes(job))];
  const label = PAGE_LABEL[trade] ?? trade.replace(/_/g, ' ');
  const list = jobs.join(', ');
  const note = GROWTH_TRADE_NOTES[trade] ?? '';
  return {
    pageKind: 'trade_city',
    trade,
    city,
    suburb: null,
    title: `${label[0]!.toUpperCase()}${label.slice(1)} in ${city}`.slice(0, 70),
    metaDescription: `A vetted handyman for ${label} in ${city}. Each job is quoted for its own work and covered by {guarantee}.`,
    intro: `We do ${label} in ${city}: ${list}. A vetted handyman comes to you, and each job is quoted for its own work. Tell us what needs doing and we will look at the work, agree what is involved and then do it properly, leaving your home tidy.`,
    benefits: ['A vetted handyman', 'A tidy finish', 'Covered by {guarantee}'],
    sections: [
      { heading: 'What we do', body: `Jobs we take on in ${city} include ${list}. ${note}` },
      {
        heading: 'The work in detail',
        body: jobs
          .map(
            (job) =>
              `${job[0]!.toUpperCase()}${job.slice(1)}: our handymen in ${city} are vetted before they take on work, and this is a job we are glad to take on. You describe it, we agree what is involved, and the work is quoted for that job alone.`,
          )
          .join(' '),
      },
      {
        heading: 'How a visit goes',
        body: 'We look at the job, do the work and clear up before we leave. A handyman we have vetted comes at the time you booked, tells you what they will do, and checks the finished work with you before they go.',
      },
      {
        heading: 'How a price is given',
        body: 'Every job is quoted for its own work, so you know what you are agreeing to before anyone comes. If the job turns out to be different from what you described, we tell you before we carry on.',
      },
      {
        heading: 'Covered by our guarantee',
        body: 'Work we do is covered by {guarantee}. If something is not right after we have finished, tell us and we will come back and put it right.',
      },
    ],
    faq: [
      { q: 'What work do you cover?', a: `For ${label} in ${city}: ${list}.` },
      { q: 'How is a price given?', a: 'Each job is quoted for its own work, before anyone comes.' },
      { q: 'Who does the work?', a: 'A handyman we have vetted.' },
      {
        q: 'Do you clear up afterwards?',
        a: 'Yes. We tidy the area where we worked before we leave.',
      },
      {
        q: 'What if something is not right?',
        a: 'Tell us and we will come back and put it right, under {guarantee}.',
      },
    ],
  };
}

const TOKEN = /\{([A-Za-z]+)\}/g;
const ALLOWED_TOKENS: readonly string[] = [...GROWTH_FIGURE_TOKENS, ...GROWTH_NAME_TOKENS];

const NUMBER_WORD =
  '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|dozen|half|double|triple)';
/** A figure or rate typed out: a digit or money sign, a number word with its unit, or a stated rate. */
const TYPED_FIGURE = new RegExp(
  `[£$€%\\d]|\\b${NUMBER_WORD}[- ](?:[a-z]+[- ]){0,2}?(?:years?|months?|weeks?|days?|hours?|minutes?|pounds?)\\b|` +
    `\\b(?:half|quarter|a\\s+third)\\s+(?:price|off|on|the\\s+(?:price|labour|cost))\\b|` +
    `\\b(?:save|saving|savings)\\s+(?:a\\s+)?(?:${NUMBER_WORD}|third)\\b|\\b${NUMBER_WORD}\\s+(?:off|discount)\\b|` +
    String.raw`\b(?:buy\s+one\W+get\s+one|bogof|two\s+for\s+one)\b|\b(?:lifetime|life-?long)\s+guarantee\b|\b(?:per\s*cent|percent|hourly|hour(?:ly)?\s+rate|per\s+hour|an\s+hour|p\/h|day\s+rate|daily\s+rate|per\s+day|by\s+the\s+(?:hour|day)|half[- ]day\s+rate|pounds?|quid|pence)\b`,
  'i',
);
/** A review, a rating, a count of customers or a claim of being the best: none may be made up, and Handy's ads quote none. */
const INVENTED_PROOF =
  /\b(?:stars?|star[- ]rated|five[- ]stars?|reviews?|reviewed|rated|ratings?|testimonials?|trustpilot|checkatrade|(?:top|best|highest)[- ]rated|award[- ]winning|voted|trusted\s+by|(?:hundreds|thousands|dozens)\s+of|(?:happy|satisfied|delighted)\s+customers|customers\s+(?:love|say|rave)|number\s+one|no\.?\s*1|best\s+in)\b/i;
const AI_WORD = /\b(?:ai|a\.i\.|artificial\s+intelligence|chat\s*bots?|bots?|models?|algorithms?)\b|gpt/i;
const GAS_WORK = /\b(?:gas|lpg|propane|boilers?|gas\s+safe|combi|flues?)\b/i;
const MULTI_TRADE =
  /\bmulti[- ]?trade\b|\bmultiple\s+trades\b|\b(?:all|every|several|many)\s+trades?\b|\b(?:full|complete|whole)\s+(?:renovation|refurbishment|rewire|bathroom|kitchen|house)\b|\b(?:bathroom|kitchen)\s+(?:refits?|installations?|fittings?|renovations?|makeovers?|upgrades?|overhauls?|remodel(?:s|ling)?|projects?)\b|\b(?:upgrade|overhaul|remodel|redo|replace|new)\s+(?:your\s+|a\s+|the\s+)?(?:whole\s+)?(?:bathroom|kitchen)\b|\brefits?\b|\bextensions?\b|\bconversions?\b|\bproject\s+manage(?:ment|d)?\b/i;

/** One stem per trade; two joined by "and", "plus" or a comma offer the two trades as one piece of work. */
const TRADE_STEM =
  '(?:plumb\\w*|wir(?:e|es|ed|ing)|rewir\\w*|electric\\w*|carpent\\w*|joiner\\w*|plaster\\w*|til(?:e|es|ing)|roof\\w*|paint\\w*|decorat\\w*|bricklay\\w*|glaz\\w*)';
/** "with X" bundles a trade only when X is work offered ("with plumbing included"), not a fitting met on the way ("with electrical sockets masked"). */
const WITH_OFFERED = String.raw`with\s+(?=${TRADE_STEM}\s+(?:included|too|work|services?|jobs?|repairs?|as\s+well|thrown\s+in)\b)`;
const TRADE_JOIN = String.raw`(?:\s*,\s*(?:and\s+|plus\s+|then\s+|${WITH_OFFERED}|including\s+|also\s+)?|\s*&\s*|\s+(?:and|plus|then|including|also|as\s+well\s+as)\s+|\s+${WITH_OFFERED})`;
/** A run of trades joined into one list: "plumbing, wiring and tiling". */
const TRADE_CHAIN = new RegExp(`\\b${TRADE_STEM}(?:${TRADE_JOIN}${TRADE_STEM})+`, 'gi');

/** Each stem's trade: "painting" and "decorating" are one trade, so naming both is not a second trade. */
const STEM_TRADE: readonly [RegExp, string][] = [
  [/^plumb/i, 'plumbing'],
  [/^(?:wir|rewir|electric)/i, 'electrical'],
  [/^(?:carpent|joiner)/i, 'carpentry'],
  [/^plaster/i, 'plastering'],
  [/^til/i, 'tiling'],
  [/^roof/i, 'roofing'],
  [/^(?:paint|decorat)/i, 'painting'],
  [/^bricklay/i, 'brickwork'],
  [/^glaz/i, 'glazing'],
];
const tradeOfStem = (word: string) => STEM_TRADE.find(([stem]) => stem.test(word))?.[1] ?? word;
/** Whether any joined list of trades holds more than one trade once aliases are resolved. */
const namesSeveralTrades = (text: string) =>
  [...text.matchAll(TRADE_CHAIN)].some(
    (chain) =>
      new Set(
        chain[0]
          .split(/[^A-Za-z]+/)
          .filter((word) => STEM_TRADE.some(([stem]) => stem.test(word)))
          .map(tradeOfStem),
      ).size > 1,
  );

/** The tokens the code fills for a kind of draft: a page's figures and names, an offer's {minimum} alone. */
const PAGE_TOKENS: readonly string[] = ALLOWED_TOKENS;
const OFFER_TOKENS: readonly string[] = ['minimum'];

function problemsInWords(
  field: string,
  text: string,
  tokens: readonly string[] = PAGE_TOKENS,
): GrowthProblem[] {
  const found: GrowthProblem[] = [];
  const unknown = new Set<string>();
  const bare = text.replace(TOKEN, (_all, name: string) => {
    if (!tokens.includes(name)) unknown.add(name);
    return ' ';
  });
  const only = tokens.map((name) => `{${name}}`).join(', ');
  for (const name of unknown)
    found.push({
      check: 'unknown_token',
      message: `${field} uses {${name}}, which the code does not fill${tokens === OFFER_TOKENS ? `: only ${only}` : ''}`,
    });
  // Any brace left over is a placeholder written wrongly, which would reach customers as typed.
  if (/[{}]/.test(bare))
    found.push({
      check: 'unknown_token',
      message: `${field} has a placeholder the code does not fill${only ? `; the only ones are ${only}` : ''}`,
    });
  if (TYPED_FIGURE.test(bare))
    found.push({
      check: 'typed_figure',
      message: `${field} types a figure or a rate; ${only ? `a figure enters only as ${only}` : 'an ad carries none'}`,
    });
  if (AI_WORD.test(bare))
    found.push({ check: 'ai_word', message: `${field} names AI or a machine as the writer` });
  if (GAS_WORK.test(bare))
    found.push({ check: 'gas_work', message: `${field} is about gas work, which Handy does not take on` });
  if (MULTI_TRADE.test(bare) || namesSeveralTrades(bare))
    found.push({ check: 'multi_trade', message: `${field} sells a project across several trades` });
  return found;
}

const norm = (value: string) => value.trim().toLowerCase();

/** The one token an offer's words may carry: the code fills it from the gift's own minimum spend. */
export const OFFER_FILLABLE_TOKEN = 'minimum';

/**
 * An offer draft's words as they enter the Offers record: {minimum} becomes the gift's minimum spend.
 * The words never carry a typed figure, so the gift's terms are the only source of a pound in them.
 */
export const fillOfferWords = (text: string, gift: Pick<OfferGift, 'minQuotePence'>): string =>
  text.replaceAll(`{${OFFER_FILLABLE_TOKEN}}`, offerPounds(gift.minQuotePence));

/**
 * The only words an offer the agent drafts may be named with: seasons, weather and plain nouns, none a
 * trade, a place or a promise. The agent names an offer; code writes the words a customer reads around
 * the name, so the offer's text can never promise work or a place the diary has not got.
 */
export const OFFER_NAME_WORDS: readonly string[] = [
  ...'spring summer autumn winter festive holiday seasonal new fresh early late another'.split(' '),
  ...'frosty misty breezy sunny windy rainy stormy golden crisp balmy snowy foggy cloudy chilly mellow'.split(
    ' ',
  ),
  ...'bright damp dry warm cool leafy blossom harvest ember amber silver copper velvet hazel maple'.split(
    ' ',
  ),
  ...'catch up jobs job offer small little home season tidy treat'.split(' '),
];
const MAX_OFFER_NAME_WORDS = 5;

/** Why an offer name is not one the agent may use, or null. */
export function offerNameProblem(name: string): string | null {
  const parts = name.toLowerCase().match(/[^\s-]+/g) ?? [];
  if (!/^[A-Za-z][A-Za-z -]*$/.test(name.trim())) return 'the name uses more than plain words';
  if (parts.length > MAX_OFFER_NAME_WORDS) return 'the name is too long';
  const stray = parts.find((part) => !OFFER_NAME_WORDS.includes(part));
  return stray === undefined ? null : 'the name uses words an offer name may not use';
}

/**
 * An offer's words as the agent's drafts carry them: code's, built around a vetted name. They promise
 * one small job on us for a larger booking, and name no trade, place or figure of their own.
 */
export function genericOfferFields(name: string, startDay: string, endDay: string): OfferDraftFields {
  const label = name.trim();
  return {
    name: label,
    pageWords: `${label}: book a job over {${OFFER_FILLABLE_TOKEN}} and get one small job on us.`,
    whatsappWords: `Hi Handy, I would like the ${label} offer`,
    startDay,
    endDay,
    snow: false,
  };
}

/** Words that follow a targeting cue without naming a place ("available in any month"). */
const NOT_A_PLACE =
  /^(?:the|your|any|all|every|each|our|one|two|three|this|that|these|those|most|some|a|an|store|stores|selected|participating|january|february|march|april|may|june|july|august|september|october|november|december|spring|summer|autumn|winter|weekdays?|weekends?|evenings?|mornings?|term|time|full|part)$/i;
/** Words that start what follows a list of places ("over {minimum}", "with a booking"), not another place. */
const TAIL_WORD =
  /^(?:over|with|when|if|from|until|till|for|on|to|after|before|during|between|at|by|while|so|then|but|just|free|get|book|call|message|text|whatsapp|as|up|off|save|once|this|that|only)$/i;
/** "available in X", "only in X", "serving X", "across X", "customers in X": what follows is the promise. */
const TARGET_CUE =
  /\b(?:(?:available|valid|offered|operating|working|based|only)\s+(?:only\s+)?(?:in|across|near|within)|serving|covering|across|customers\s+in|homes\s+in)\s+([^.!?;:()\n]{1,80})/gi;
/** Towns an offer's words might name beside a cue-free mention ("Leeds only"); a covered one is fine. */
export const GROWTH_KNOWN_PLACES: readonly string[] = [
  'Birmingham',
  'Bradford',
  'Brighton',
  'Bristol',
  'Cambridge',
  'Cardiff',
  'Coventry',
  'Edinburgh',
  'Glasgow',
  'Hull',
  'Leeds',
  'Leicester',
  'Liverpool',
  'London',
  'Manchester',
  'Newcastle',
  'Norwich',
  'Oxford',
  'Plymouth',
  'Portsmouth',
  'Sheffield',
  'Southampton',
  'Stoke',
  'Sunderland',
  'Wolverhampton',
  'York',
];

/**
 * The place the words promise that the business's areas do not hold, or null. A targeting cue is read
 * with the longest run of words that names a covered place; if none does, what follows the cue is the
 * unresolved target. A known town named anywhere, in any case, that is not covered is also refused.
 */
function unresolvedPlace(text: string, coverage: GrowthCoverage): string | null {
  const covered = new Set(coverage.areas.flatMap((a) => [a.name, ...a.places].map(norm)));
  const holds = (words: string[]) =>
    [3, 2, 1].some((n) => words.length >= n && covered.has(norm(words.slice(0, n).join(' '))));
  for (const match of text.matchAll(TARGET_CUE)) {
    // Every item of the list is a target, whatever its case: "Nottingham, Beeston and mansfield". A
    // tail word such as "over" ends the list.
    const items = match[1]!
      .replace(/\{[A-Za-z]+\}/g, ' ')
      .split(/\s*(?:,|&|\band\b|\bor\b|\bplus\b|\bas\s+well\s+as\b|\/)\s*/i)
      .map((item) =>
        item
          .trim()
          .replace(/^(?:including|also|as\s+well\s+as)\s+/i, '')
          .split(/\s+/)
          .filter(Boolean),
      )
      .filter((words) => words.length);
    for (const [i, words] of items.entries()) {
      if (NOT_A_PLACE.test(words[0]!) && !covered.has(norm(words[0]!))) continue;
      if (i > 0 && TAIL_WORD.test(words[0]!)) break;
      if (!holds(words)) return words.slice(0, 2).join(' ');
    }
  }
  const shut = coverage.withoutRoom?.find((name) =>
    new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text),
  );
  if (shut) return shut;
  return (
    GROWTH_KNOWN_PLACES.find(
      (name) => !covered.has(norm(name)) && new RegExp(`\\b${name}\\b`, 'i').test(text),
    ) ?? null
  );
}

/** What each trade is called in a customer's words, beside its own name. */
const TRADE_CLAIM: Readonly<Record<string, string>> = {
  plumbing: 'plumbers?|plumbing\\s+(?:work|repairs?|jobs?|services?)',
  electrical: 'electricians?|electrical\\s+(?:work|repairs?|jobs?|services?)|rewiring',
  carpentry: 'carpenters?|carpentry|joiners?',
  painting: 'painters?|decorators?|painting(?:\\s+and\\s+decorating)?',
  tiling: 'tilers?|tiling',
  plastering: 'plasterers?|plastering',
  lock_change: 'locksmiths?',
  guttering: 'guttering',
  pressure_washing: 'pressure[- ]washing',
  fencing: 'fencing',
  garden_maintenance: 'gardeners?|gardening',
  flooring: 'flooring',
  windows: 'window\\s+(?:repairs?|fitting)',
};
/** Whether the words offer a trade: its own name, its usual names, or its plural. */
export const tradeClaimed = (text: string, trade: string) =>
  new RegExp(
    `\\b(?:${trade.replace(/_/g, '[ _-]')}s?${TRADE_CLAIM[trade] ? `|${TRADE_CLAIM[trade]}` : ''})\\b`,
    'i',
  ).test(text);

/** The first trade the words offer that nobody cleared holds. */
const uncoveredTrade = (text: string, coverage: GrowthCoverage) =>
  GROWTH_TRADES.find((name) => tradeClaimed(text, name) && !coverage.coversTrade(name));

/** Every word the draft would show a customer, with the field it is in. */
export function growthDraftWords(draft: GrowthDraftInput): { field: string; text: string }[] {
  if (draft.kind === 'campaign')
    return draft.fields.angles.flatMap((angle, i) => [
      { field: `angle ${i + 1} headline`, text: angle.headline },
      { field: `angle ${i + 1} line 1`, text: angle.lines[0] },
      { field: `angle ${i + 1} line 2`, text: angle.lines[1] },
    ]);
  if (draft.kind === 'offer') {
    const f = draft.fields;
    return [
      { field: 'name', text: f.name },
      { field: 'pageWords', text: f.pageWords },
      { field: 'whatsappWords', text: f.whatsappWords },
    ];
  }
  const f = draft.fields;
  return [
    { field: 'title', text: f.title },
    { field: 'metaDescription', text: f.metaDescription },
    { field: 'intro', text: f.intro },
    ...f.benefits.map((text, i) => ({ field: `benefits ${i + 1}`, text })),
    ...f.sections.flatMap((s, i) => [
      { field: `section ${i + 1} heading`, text: s.heading },
      { field: `section ${i + 1} body`, text: s.body },
    ]),
    ...f.faq.flatMap((q, i) => [
      { field: `question ${i + 1}`, text: q.q },
      { field: `answer ${i + 1}`, text: q.a },
    ]),
  ];
}

/**
 * The checks a campaign brief meets on every save and edit. Its words are ad words: no typed figure or rate,
 * no review or count of customers, no AI, no gas work, no place or trade the business does not cover, and a
 * price only as `{minimum}` on the live-offer angle, which the code fills from the offer's own gift. Its
 * photos are Handy's own website's, never a customer's.
 */
function campaignProblems(fields: CampaignDraftFields, coverage: GrowthCoverage): GrowthProblem[] {
  const problems: GrowthProblem[] = [];
  for (const [i, angle] of fields.angles.entries()) {
    const label = `angle ${i + 1}`;
    const texts = [
      { field: `${label} headline`, text: angle.headline },
      { field: `${label} line 1`, text: angle.lines[0] },
      { field: `${label} line 2`, text: angle.lines[1] },
    ];
    for (const { field, text } of texts) {
      let words = text;
      if (angle.source !== 'live_offer' && /\{minimum\}/.test(text)) {
        problems.push({
          check: 'price_without_offer',
          message: `${field} names a price, and a price comes only from the live offer`,
        });
        words = text.replaceAll('{minimum}', ' ');
      }
      problems.push(...problemsInWords(field, words, angle.source === 'live_offer' ? OFFER_TOKENS : []));
      if (INVENTED_PROOF.test(words.replace(TOKEN, ' ')))
        problems.push({
          check: 'invented_review',
          message: `${field} quotes a review, a rating or a count of customers, which the ad may not make up`,
        });
      const place = unresolvedPlace(words, coverage);
      if (place)
        problems.push({
          check: 'place_not_covered',
          message: `${field} targets ${place}, which is not a place the business covers`,
        });
      const offered = uncoveredTrade(words, coverage);
      if (offered)
        problems.push({
          check: 'trade_not_covered',
          message: `${field} offers ${offered.replace(/_/g, ' ')}, which the business does not cover`,
        });
    }
    if (angle.trade !== null && (!GROWTH_TRADES.includes(angle.trade) || !coverage.coversTrade(angle.trade)))
      problems.push({
        check: 'trade_not_covered',
        message: `${label} is for ${angle.trade}, which the business does not cover`,
      });
    if (!Object.hasOwn(CAMPAIGN_PHOTOS, angle.photo))
      problems.push({
        check: 'customer_photo',
        message: `${label} uses a photo that is not one of Handy's own website's`,
      });
  }
  return problems;
}

/**
 * Every content check a draft must pass, run on each save and on each edit. An empty list is a draft
 * that may wait for the founder; each problem names its check and the field.
 */
export function checkGrowthDraft(input: unknown, coverage: GrowthCoverage): GrowthProblem[] {
  const parsed = GrowthDraftInput.safeParse(input);
  if (!parsed.success)
    return parsed.error.issues.map((issue) => ({
      check: 'shape' as const,
      message: `${issue.path.join('.') || 'draft'}: ${issue.message}`,
    }));
  const draft = parsed.data;
  if (draft.kind === 'campaign') return campaignProblems(draft.fields, coverage);
  const problems = growthDraftWords(draft).flatMap(({ field, text }) =>
    problemsInWords(field, text, draft.kind === 'offer' ? OFFER_TOKENS : PAGE_TOKENS),
  );
  if (draft.kind === 'offer') {
    const { startDay, endDay } = draft.fields;
    if (endDay < startDay) problems.push({ check: 'dates', message: 'the offer ends before it starts' });
    // An offer is business-wide, but its words may not target a place or a trade the business does not cover.
    for (const { field, text } of growthDraftWords(draft)) {
      const place = unresolvedPlace(text, coverage);
      if (place)
        problems.push({
          check: 'place_not_covered',
          message: `${field} targets ${place}, which is not a place the business covers`,
        });
      const trade = uncoveredTrade(text, coverage);
      if (trade)
        problems.push({
          check: 'trade_not_covered',
          message: `${field} offers ${trade.replace(/_/g, ' ')}, which the business does not cover`,
        });
    }
    return problems;
  }
  for (const { field, text } of growthDraftWords(draft)) {
    // The renderer has no minimum charge to fill on a page, so the token would reach a visitor as typed.
    if (/\{minimum\}/.test(text))
      problems.push({
        check: 'unknown_token',
        message: `${field} uses {minimum}, which a page does not fill`,
      });
    const place = unresolvedPlace(text, coverage);
    if (place)
      problems.push({
        check: 'place_not_covered',
        message: `${field} targets ${place}, which is not a place the business covers`,
      });
    const offered = uncoveredTrade(text, coverage);
    if (offered && !problems.some((p) => p.check === 'trade_not_covered'))
      problems.push({
        check: 'trade_not_covered',
        message: `${field} offers ${offered.replace(/_/g, ' ')}, which the business does not cover`,
      });
  }
  const f = draft.fields;
  problems.push(...pageThinProblems(f));
  if (!GROWTH_TRADES.some((trade) => norm(trade) === norm(f.trade)) || !coverage.coversTrade(f.trade))
    problems.push({ check: 'trade_not_covered', message: `${f.trade} is not a trade the business covers` });
  if (/[,&/+]|\band\b/i.test(f.trade))
    problems.push({ check: 'multi_trade', message: 'a page is for one trade' });
  const unreachable = pageTargetProblem(f);
  if (unreachable) problems.push({ check: 'shape', message: unreachable });
  const area = coverage.areas.find((a) => norm(a.name) === norm(f.city));
  if (!area)
    problems.push({ check: 'place_not_covered', message: `${f.city} is not an area the business covers` });
  if ((f.pageKind === 'trade_suburb') !== (f.suburb !== null))
    problems.push({ check: 'shape', message: 'a suburb page names its suburb and a city page does not' });
  if (f.suburb !== null && area && !area.places.some((p) => norm(p) === norm(f.suburb!)))
    problems.push({
      check: 'place_not_covered',
      message: `${f.suburb} is not a place in ${area.name}, which the business covers`,
    });
  return problems;
}

// ---------------------------------------------------------------- the screen

export const GrowthDraftView = z.object({
  id,
  kind: z.enum(GROWTH_DRAFT_KINDS),
  state: z.enum(GROWTH_DRAFT_STATES),
  fields: z.union([PageDraftFields, OfferDraftViewFields, CampaignDraftFields]),
  /** An offer draft's snow, beside its fields so an older browser's strict parse of them still holds. */
  snow: z.boolean().default(false),
  reason: GrowthReason,
  createdAt: z.iso.datetime(),
  /** When a draft nobody answers lapses. */
  lapsesAt: z.iso.datetime(),
  /** The founder changed the words before approving them. */
  edited: z.boolean(),
  /** An offer draft's gift terms, as the code would copy them now; null on a page. Never written by the agent. */
  gift: OfferGift.nullable().default(null),
});
export type GrowthDraftView = z.infer<typeof GrowthDraftView>;

export const GrowthDraftsView = z.object({
  /** Set once, when the weekly Search Console read was refused by Google (a key that no longer works); never again until the next refusal after a good read. */
  searchConsoleRefused: z.strictObject({ at: z.iso.datetime() }).nullable().default(null),
  /** Set once, when the monthly spend cap stopped a weekly Maps rank check; again only after a check has run in between. */
  mapsRankCapped: z.strictObject({ at: z.iso.datetime() }).nullable().default(null),
  /** Set once, when the monthly rival-ad scan found Meta's library had no UK ads and kept Google's alone; again only after a scan with Meta's ads has come between. */
  adScanMetaEmpty: z.strictObject({ at: z.iso.datetime() }).nullable().default(null),
  /** Each distinct way treg stopped a weekly read (the monthly cap, or a refusal only a person can mend), told once, and only while no call has been answered since. */
  tregStops: z.array(TregStop).default([]),
  /** The latest Maps rank check and the one before it; null until one has been read. */
  mapsRank: GrowthMapsRank.nullable().default(null),
  /** Set once, when the weekly indexing check found something changed: how many listed pages Google has and the pages that left or gained a reason. */
  pageIndexing: PageIndexingNews.nullable().default(null),
  waiting: z.array(GrowthDraftView),
  /** The title of each job a figure names, so a number opens its jobs. */
  jobs: z.array(z.object({ jobId: id, title: z.string() })),
  max: z.number().int().positive(),
});
export type GrowthDraftsView = z.infer<typeof GrowthDraftsView>;

/** What a verdict answers with: the panel reads the waiting list again itself. */
export const GrowthAnswered = z.strictObject({
  id,
  state: z.enum(['approved', 'changed', 'rejected']),
});
export type GrowthAnswered = z.infer<typeof GrowthAnswered>;

/**
 * `giftRevision` is `offerGiftRevision` of the gift the panel showed on an offer draft: the server
 * chooses the gift and refuses the approval when it is no longer that one. A page draft sends none.
 */
export const GrowthApproveRequest = z.strictObject({ giftRevision: z.string().max(100).optional() });
/** Change, then approve: the founder's edit, checked like any save. */
export const GrowthChangeRequest = z.strictObject({
  draft: GrowthDraftInput,
  giftRevision: z.string().max(100).optional(),
});
export const GrowthRejectRequest = z.strictObject({
  reason: words(300).regex(/^[^\n\r]*$/, 'a reason is one line'),
});

/** Why the API refused a verdict. */
export const GROWTH_REFUSALS = [
  'not_found',
  'not_waiting',
  'content',
  'too_many_waiting',
  'gift_changed',
] as const;
export type GrowthRefusal = (typeof GROWTH_REFUSALS)[number];

/** The routes the founder's panel uses. Spread into `API_ROUTES` (./api); only types come from ./api. */
export const GROWTH_ROUTES = {
  growthDrafts: { path: '/v1/growth/drafts', anyOf: ['growth.approve'], response: GrowthDraftsView },
  growthDraftApprove: {
    path: '/v1/growth/drafts/:id/approve',
    method: 'POST',
    anyOf: ['growth.approve'],
    body: GrowthApproveRequest,
    response: GrowthAnswered,
  },
  growthDraftChange: {
    path: '/v1/growth/drafts/:id/change',
    method: 'POST',
    anyOf: ['growth.approve'],
    body: GrowthChangeRequest,
    response: GrowthAnswered,
  },
  /** The panel says it has shown these treg stops; only now are they marked told. */
  growthTregStopsShown: {
    path: '/v1/growth/treg-stops/shown',
    method: 'POST',
    anyOf: ['growth.approve'],
    body: TregStopsShown,
    response: z.strictObject({ shown: z.number().int().nonnegative() }),
  },
  growthDraftReject: {
    path: '/v1/growth/drafts/:id/reject',
    method: 'POST',
    anyOf: ['growth.approve'],
    body: GrowthRejectRequest,
    response: GrowthAnswered,
  },
} as const satisfies Record<string, ApiRoute>;
