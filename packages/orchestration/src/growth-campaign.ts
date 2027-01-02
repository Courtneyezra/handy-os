/**
 * The growth skill's monthly campaign brief (HAO-2130, part ad-scan-brief). After the month's rival-ad scan
 * (`ad-scan.ts`) the skill drafts one brief for the founder as a `campaign` draft: three angles from Handy's
 * own figures (paid jobs by trade, room in the diary, the live offer), each with a headline, two lines of ad
 * words and a photo from Handy's own website. Code decides first (rule 4): it chooses the three angles and
 * their figures and the photo, and the drafter only words them, with what rivals' ads say to stand apart
 * from. The draft goes through `saveGrowthDraft`, so the content checks and the founder's yes hold.
 *
 * The brief drafts and nothing more: a campaign goes live only by the founder's hand, and an approved brief
 * is what a person turns into a paused Meta campaign on request.
 */
import {
  CAMPAIGN_ANGLES,
  GROWTH_TRADE_JOBS,
  MAX_WAITING_GROWTH_DRAFTS,
  campaignPhotoFor,
  type CampaignDraftFields,
  type GrowthCampaignAngleBrief,
  type GrowthCampaignWords,
  type GrowthDrafter,
  type GrowthFigure,
  type GrowthRead,
} from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { readGrowthDecisions } from '@handy-os/desk';
import { and, desc, eq } from 'drizzle-orm';
import { latestAdScan } from './ad-scan';
import {
  GrowthDraftRefusedError,
  growthCoverage,
  lockGrowth,
  readWaitingGrowthDrafts,
  saveGrowthDraft,
} from './growth-drafts';
import {
  GROWTH_AGENT,
  causeOf,
  founderReasons,
  growthDraftingOn,
  paidJobsByTrade,
  readGrowth,
} from './growth-skill';

const DAY_MS = 86_400_000;
/** How many of rivals' ads the drafter is shown. */
const RIVAL_ADS_SHOWN = 8;
/** How many of the founder's reasons for turning a brief down it is shown. */
const TURNED_DOWN_SHOWN = 5;

const receipt = (month: string) => `growth.campaign:${month}`;
const tradeWords = (trade: string) => trade.replace(/_/g, ' ');

export interface CampaignBriefReport {
  status: 'off' | 'ran';
  drafted: { id: string }[];
  skipped: string[];
}

interface Angle {
  brief: GrowthCampaignAngleBrief;
  figure: GrowthFigure;
  trade: string | null;
  photo: string;
}

/**
 * The three angles the figures back, in this order of preference: the trade with the most paid jobs, the
 * trade with the most free days, the live offer, then the next of each. A month with fewer than three drafts nothing.
 */
export function chooseCampaignAngles(
  read: GrowthRead,
  now: Date,
  coversTrade: (trade: string) => boolean,
): Angle[] {
  const paid = paidJobsByTrade(read).filter((row) => coversTrade(row.trade) && GROWTH_TRADE_JOBS[row.trade]);
  const byTrade = new Map<string, number>();
  for (const row of read.room)
    if (coversTrade(row.trade) && GROWTH_TRADE_JOBS[row.trade])
      byTrade.set(row.trade, (byTrade.get(row.trade) ?? 0) + row.freeDays);
  const diary = [...byTrade]
    .filter(([, freeDays]) => freeDays > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  const tradeAngle = (
    source: 'paid_jobs_by_trade' | 'diary_room',
    trade: string,
    figure: GrowthFigure,
  ): Angle => ({
    brief: {
      source,
      trade: tradeWords(trade),
      work: [...GROWTH_TRADE_JOBS[trade]!],
      figure: { label: figure.label, value: figure.value },
    },
    figure,
    trade,
    photo: campaignPhotoFor(trade),
  });
  const paidAngle = (index: number): Angle[] => {
    const row = paid[index];
    if (!row) return [];
    const label = `Paid jobs for ${tradeWords(row.trade)} from the website's pages, last 12 weeks`;
    return [
      tradeAngle('paid_jobs_by_trade', row.trade, {
        source: 'paid_jobs_by_trade',
        label,
        value: row.jobIds.length,
        jobIds: row.jobIds,
      }),
    ];
  };
  const diaryAngle = (index: number): Angle[] => {
    const row = diary[index];
    if (!row) return [];
    return [
      tradeAngle('diary_room', row[0], {
        source: 'diary_room',
        label: `Free ${tradeWords(row[0])} days over the next 28 days`,
        value: row[1],
        jobIds: [],
      }),
    ];
  };
  const offerAngle = (): Angle[] => {
    if (!read.liveOffer) return [];
    const days = Math.max(
      0,
      Math.ceil((Date.parse(`${read.liveOffer.endDay}T23:59:59Z`) - now.getTime()) / DAY_MS),
    );
    const figure: GrowthFigure = {
      source: 'live_offer',
      label: 'Days left of the live offer',
      value: days,
      jobIds: [],
    };
    return [
      {
        brief: { source: 'live_offer', trade: null, work: [], figure: { label: figure.label, value: days } },
        figure,
        trade: null,
        photo: campaignPhotoFor(null),
      },
    ];
  };

  const queue = [
    ...paidAngle(0),
    ...diaryAngle(0),
    ...offerAngle(),
    ...paidAngle(1),
    ...diaryAngle(1),
    ...paidAngle(2),
    ...diaryAngle(2),
  ];
  const chosen: Angle[] = [];
  for (const angle of queue)
    if (!chosen.some((c) => c.brief.source === angle.brief.source && c.trade === angle.trade))
      chosen.push(angle);
  return chosen.slice(0, CAMPAIGN_ANGLES);
}

/** The fields code builds from the chosen angles and the drafter's words, in the angles' order. */
export function campaignFields(
  month: string,
  angles: readonly Angle[],
  words: GrowthCampaignWords,
): CampaignDraftFields {
  return {
    month,
    angles: angles.map((angle, i) => ({
      source: angle.brief.source,
      trade: angle.trade,
      headline: words.angles[i]!.headline.trim(),
      lines: [words.angles[i]!.lines[0].trim(), words.angles[i]!.lines[1].trim()],
      photo: angle.photo,
    })),
  };
}

const { growthDrafts, events } = schema;

async function alreadyDrafted(scope: BusinessScope, month: string) {
  const [row] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.idempotencyKey, `growth_draft.saved:${receipt(month)}`),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** The founder's reasons for turning earlier briefs down, as plain causes code chose. */
async function turnedDownBriefs(scope: BusinessScope): Promise<string[]> {
  const rejected = await scope.tx
    .select({ id: growthDrafts.id })
    .from(growthDrafts)
    .where(
      and(
        eq(growthDrafts.businessId, scope.businessId),
        eq(growthDrafts.kind, 'campaign'),
        eq(growthDrafts.state, 'rejected'),
      ),
    )
    .orderBy(desc(growthDrafts.decidedAt))
    .limit(TURNED_DOWN_SHOWN);
  const reasons: string[] = [];
  for (const { id } of rejected)
    reasons.push(causeOf((await readGrowthDecisions(scope, id)).slice(-1)[0]?.rationale ?? null));
  return reasons;
}

/** The month's one brief. With the founder's `growth.drafting` switch off, or without a drafter for briefs, nothing is drafted. */
export async function runCampaignBrief(
  db: Database,
  business: { businessId: string },
  input: {
    now: Date;
    runOn: string;
    drafter: GrowthDrafter;
    assertCurrent?: (scope: BusinessScope) => Promise<void>;
  },
): Promise<CampaignBriefReport> {
  const { now, runOn, drafter } = input;
  const month = runOn.slice(0, 7);
  if (!drafter.draftCampaign) return { status: 'off', drafted: [], skipped: [] };

  type Plan =
    | { skipped: string[] }
    | {
        skipped?: undefined;
        angles: Angle[];
        rivals: { advertiser: string; words: string }[];
        turnedDown: string[];
      };
  const plan = await withBusiness<Plan | null>(db, business, async (scope) => {
    if (!(await growthDraftingOn(scope))) return null;
    if (await alreadyDrafted(scope, month)) return { skipped: ['campaign: already drafted this month'] };
    if ((await readWaitingGrowthDrafts(scope, now)).length >= MAX_WAITING_GROWTH_DRAFTS)
      return { skipped: ['campaign: the founder already has three drafts waiting'] };
    const read = await readGrowth(scope, now);
    const coverage = await growthCoverage(scope, now);
    const angles = chooseCampaignAngles(read, now, (trade) => coverage.coversTrade(trade));
    if (angles.length < CAMPAIGN_ANGLES)
      return { skipped: ['campaign: fewer than three angles have a figure behind them'] };
    const scan = await latestAdScan(scope);
    return {
      angles,
      rivals: (scan?.ads ?? [])
        .filter((ad) => ad.words)
        .slice(0, RIVAL_ADS_SHOWN)
        .map((ad) => ({ advertiser: ad.advertiser, words: ad.words })),
      turnedDown: [...founderReasons(read.verdicts), ...(await turnedDownBriefs(scope))],
    };
  });
  if (!plan) return { status: 'off', drafted: [], skipped: [] };
  if (plan.skipped) return { status: 'ran', drafted: [], skipped: plan.skipped };

  const words = await drafter.draftCampaign({
    month,
    angles: plan.angles.map((angle) => angle.brief),
    rivals: plan.rivals,
    turnedDown: plan.turnedDown,
  });
  if (!words) return { status: 'ran', drafted: [], skipped: ['campaign: the drafter wrote nothing'] };

  return withBusiness(db, business, async (scope) => {
    await lockGrowth(scope);
    await input.assertCurrent?.(scope);
    if (!(await growthDraftingOn(scope))) return { status: 'off' as const, drafted: [], skipped: [] };
    if (await alreadyDrafted(scope, month))
      return { status: 'ran' as const, drafted: [], skipped: ['campaign: already drafted this month'] };
    try {
      const { id } = await saveGrowthDraft(scope, {
        draft: { kind: 'campaign', fields: campaignFields(month, plan.angles, words) },
        reason: { figures: plan.angles.map((angle) => angle.figure) },
        by: GROWTH_AGENT,
        now,
        idempotencyKey: receipt(month),
      });
      return { status: 'ran' as const, drafted: [{ id }], skipped: [] };
    } catch (error) {
      if (!(error instanceof GrowthDraftRefusedError)) throw error;
      return {
        status: 'ran' as const,
        drafted: [],
        skipped: [
          `campaign: refused (${error.refusal})${error.problems.length ? `: ${error.problems.map((p) => p.message).join('; ')}` : ''}`,
        ],
      };
    }
  });
}
