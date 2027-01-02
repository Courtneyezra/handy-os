/**
 * What the growth skill reads and what it is briefed with (HAO-1300). The read is figures and job
 * ids: no customer's name, number, address or words ever enter it, so the model that words a draft
 * cannot repeat one, and an erasure finds a figure's jobs by their ids alone. The only text in it
 * that a person typed is none: an offer is read by a reference and a label built from its dates, and a
 * verdict's reason is a line code builds from the draft and, for a no, one of a few causes it chose for
 * the founder's note when the note says exactly one, never the note.
 *
 * Pure: the read is @handy-os/orchestration's `readGrowth`, the weekly run is its `runGrowthWeek`, and the
 * model-backed drafter is @handy-os/agents' `modelGrowthDrafter`.
 */
import { z } from 'zod';
import { CAMPAIGN_ANGLES, CAMPAIGN_ANGLE_SOURCES, GrowthFigure, GROWTH_DRAFT_KINDS } from './growth-drafts';
import { GrowthPageIndexing } from './page-indexing';
import { GrowthSearchConsole } from './search-console';
import { GrowthMapsRank } from './maps-rank';

/** How far back paid jobs are counted, in weeks. */
export const GROWTH_PAID_WEEKS = 12;
/** How far ahead the diary's room is counted, in days (four weeks). */
export const GROWTH_ROOM_DAYS = 28;
/** The founder's last verdicts the skill reads back. */
export const GROWTH_VERDICTS_READ = 20;
/** A rejected offer draft holds the skill off drafting another offer for this many days. */
export const GROWTH_OFFER_COOLDOWN_DAYS = 28;
/** A day with this many free minutes or more counts as room. */
export const GROWTH_ROOM_MINUTES = 60;

const id = z.uuid();

/** Paid jobs (`invoice.paid`) in one group, each listed by id. */
export const GrowthPaidGroup = z.strictObject({
  group: z.string().min(1).max(200),
  paid: z.number().int().min(0),
  jobIds: z.array(id),
});
export type GrowthPaidGroup = z.infer<typeof GrowthPaidGroup>;

/**
 * An offer as the skill reads it: an opaque reference and a label code builds from its dates. The name
 * the founder typed in the Offers editor is free text of up to sixty characters, so it never enters the
 * read; the Offers screen and a job's offer key keep it, and `ref` is a hash of that key.
 */
export const GrowthOfferLine = z.strictObject({
  ref: z.string().regex(/^[0-9a-f]{12}$/),
  label: z.string(),
  startDay: z.iso.date(),
  endDay: z.iso.date(),
});

/** Free days a trade has in an area over the next four weeks: summed over the handymen who hold it. */
export const GrowthRoom = z.strictObject({
  trade: z.string(),
  area: z.string(),
  freeDays: z.number().int().min(0),
  handymen: z.number().int().min(0),
});
export type GrowthRoom = z.infer<typeof GrowthRoom>;

/** What a draft was, as the founder answered it: the identity of the work, never the words. */
export const GrowthVerdictLine = z.strictObject({
  draftId: id,
  kind: z.enum(GROWTH_DRAFT_KINDS),
  state: z.enum(['approved', 'changed', 'rejected']),
  /** A line code builds from the draft's identity, the verdict and, for a no, a plain cause it chose when the note says exactly one; the founder's note itself never reaches the read. */
  reason: z.string().nullable(),
  decidedAt: z.iso.datetime(),
  subject: z.strictObject({
    trade: z.string().nullable(),
    city: z.string().nullable(),
    suburb: z.string().nullable(),
    startDay: z.iso.date().nullable(),
    endDay: z.iso.date().nullable(),
  }),
});
export type GrowthVerdictLine = z.infer<typeof GrowthVerdictLine>;

export const GrowthRead = z.strictObject({
  asOf: z.iso.datetime(),
  paidByPage: z.array(GrowthPaidGroup),
  paidByCampaign: z.array(GrowthPaidGroup),
  /** By the version token of a page test (`websiteVersionToken`), with the test it belongs to. */
  pageTests: z.array(GrowthPaidGroup.extend({ test: z.string() })),
  paidByOffer: z.array(GrowthPaidGroup.extend({ label: z.string() })),
  liveOffer: GrowthOfferLine.nullable(),
  upcomingOffers: z.array(GrowthOfferLine),
  /** The latest weekly Search Console read: clicks, impressions and position by page and query. Null until one has been read. */
  searchConsole: GrowthSearchConsole.nullable(),
  /** Where the Business Profile ranks in Google Maps around the premises: the latest week and the one before. Null until one has been read. */
  mapsRank: GrowthMapsRank.nullable(),
  /** The latest weekly indexing check: each listed page's state in Google. Report only: nothing ranks or drafts from it. Null until one has run. */
  pageIndexing: GrowthPageIndexing.nullable(),
  verdicts: z.array(GrowthVerdictLine).max(GROWTH_VERDICTS_READ),
  room: z.array(GrowthRoom),
});
export type GrowthRead = z.infer<typeof GrowthRead>;

// ---------------------------------------------------------------- what a drafter is given

const Figures = z.array(GrowthFigure);

/** Code chose the trade and the place; the drafter chooses which of the trade's reviewed work to lead with. */
export const GrowthPageBrief = z.strictObject({
  trade: z.string(),
  /** The reviewed work the trade covers (`GROWTH_TRADE_JOBS`): the only work a page may name. */
  jobs: z.array(z.string()),
  city: z.string(),
  places: z.array(z.string()),
  figures: Figures,
  /** The founder's reasons for turning earlier drafts down, to avoid repeating them. */
  turnedDown: z.array(z.string()),
});
export type GrowthPageBrief = z.infer<typeof GrowthPageBrief>;

/** Code chose the dates; the drafter words the offer. The gift's terms are never in it. */
export const GrowthOfferBrief = z.strictObject({
  startDay: z.iso.date(),
  endDay: z.iso.date(),
  figures: Figures,
  turnedDown: z.array(z.string()),
});
export type GrowthOfferBrief = z.infer<typeof GrowthOfferBrief>;

/** One angle code chose for the month's campaign brief: the figure behind it and the reviewed work it may speak of. */
export const GrowthCampaignAngleBrief = z.strictObject({
  source: z.enum(CAMPAIGN_ANGLE_SOURCES),
  /** The trade as it reads in words; null on the live-offer angle. */
  trade: z.string().nullable(),
  /** The reviewed work the trade covers (`GROWTH_TRADE_JOBS`): the only work an ad may name. */
  work: z.array(z.string()),
  figure: z.strictObject({ label: z.string(), value: z.number().int().min(0) }),
});
export type GrowthCampaignAngleBrief = z.infer<typeof GrowthCampaignAngleBrief>;

/**
 * Code chose the three angles and their figures; the drafter words each one. `rivals` are what rivals' ads
 * said in the latest scan, to stand apart from and never to copy; it carries their words, which are untrusted.
 */
export const GrowthCampaignBrief = z.strictObject({
  month: z.string(),
  angles: z.array(GrowthCampaignAngleBrief).length(CAMPAIGN_ANGLES),
  rivals: z.array(z.strictObject({ advertiser: z.string(), words: z.string() })),
  turnedDown: z.array(z.string()),
});
export type GrowthCampaignBrief = z.infer<typeof GrowthCampaignBrief>;

/** The headline and two lines of ad words for each angle, in the order the brief gave them. */
export const GrowthCampaignWords = z.strictObject({
  angles: z
    .array(z.strictObject({ headline: z.string(), lines: z.tuple([z.string(), z.string()]) }))
    .length(CAMPAIGN_ANGLES),
});
export type GrowthCampaignWords = z.infer<typeof GrowthCampaignWords>;

/** Words a draft, or nothing. A drafter that cannot word one returns null and the week drafts none. */
export interface GrowthDrafter {
  /** Picks, from `brief.jobs`, the work to lead with, most important first; code composes the page. */
  draftPage(brief: GrowthPageBrief): Promise<{ lead: string[] } | null>;
  /** Names an offer; code writes its words. */
  draftOffer(brief: GrowthOfferBrief): Promise<{ name: string } | null>;
  /** Words the month's campaign brief's angles. A drafter without it drafts no brief. */
  draftCampaign?(brief: GrowthCampaignBrief): Promise<GrowthCampaignWords | null>;
}
