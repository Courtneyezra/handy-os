/**
 * The growth skill's weekly run and its one read (HAO-1300, piece 8 of the skill register).
 *
 * `readGrowth` is the skill's `read_growth` tool: paid jobs (`invoice.paid`) by landing page, by
 * campaign, by page-test version and by offer, the live and upcoming offers, the founder's last
 * twenty verdicts with their reasons, and each trade's room in each area over four weeks, read
 * through `capacityOverDays`. It returns figures, dates and job ids and never a customer's name,
 * number, address or words.
 *
 * `runGrowthWeek` is what the queue's `growth.weekly` wakes. Code decides first (rule 4): it picks
 * the trade and place, or the dates, from the figures and the diary, and refuses any it must not
 * draft: no room, outside the service area or the work covered, already waiting or approved, or
 * turned down by the founder. Only then does the drafter word it. The draft goes through
 * `saveGrowthDraft`, so the content checks and the limit of three waiting hold, and nothing reaches
 * a customer until the founder says yes. With `growth.drafting` off it reads nothing and drafts
 * nothing.
 */
import {
  agentActor,
  GROWTH_OFFER_COOLDOWN_DAYS,
  GROWTH_PAID_WEEKS,
  GROWTH_ROOM_DAYS,
  GROWTH_ROOM_MINUTES,
  GROWTH_TRADES,
  GROWTH_VERDICTS_READ,
  holdsTrade,
  liveOffer,
  offerLastMoment,
  parseWebsiteVersionToken,
  POSTCODE_DISTRICT_POINTS,
  type Actor,
  type GrowthDrafter,
  type GrowthFigure,
  type GrowthOfferBrief,
  type GrowthPageBrief,
  type GrowthPaidGroup,
  type GrowthRead,
  type GrowthRoom,
  type GrowthVerdictLine,
  type OfferDraftFields,
  type PageDraftFields,
} from '@handy-os/contracts';
import { schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { readGrowthDecisions, readOffers, readServiceAreas } from '@handy-os/desk';
import {
  addDays,
  capacityOverDays,
  distanceMiles,
  ukDay,
  vettedHandymen,
  type VettedHandyman,
} from '@handy-os/scheduling';
import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import {
  growthCoverage,
  GrowthDraftRefusedError,
  readWaitingGrowthDrafts,
  saveGrowthDraft,
} from './growth-drafts';

const { events, growthDrafts, jobs, settings } = schema;

const DAY_MS = 86_400_000;
export const GROWTH_DRAFTING_SETTING = 'growth.drafting';
/** Who drafts: the one Handy agent. */
export const GROWTH_AGENT: Actor = agentActor('handy');
/** An offer starts this many days after the run, so the founder has a week to answer it. */
const OFFER_LEAD_DAYS = 7;
const OFFER_LENGTH_DAYS = 14;

// ---------------------------------------------------------------- the switch

/** Whether the weekly run drafts. Off until the founder switches it on. */
export async function growthDraftingOn(scope: BusinessScope): Promise<boolean> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, GROWTH_DRAFTING_SETTING)));
  return row?.value === true;
}

/** The founder's switch, through the one settings writer. The caller has checked `growth.approve`. */
export async function setGrowthDrafting(scope: BusinessScope, on: boolean, by: Actor, now: Date) {
  return writeSetting(scope, {
    key: GROWTH_DRAFTING_SETTING,
    value: on,
    by,
    at: now,
    reason: on ? 'The founder switched the growth drafts on' : 'The founder switched the growth drafts off',
  });
}

// ---------------------------------------------------------------- read_growth

const norm = (value: string) => value.trim().toLowerCase();
const slug = (value: string) => norm(value).replace(/[^a-z0-9]+/g, '-');

/** Paid jobs of the window with the tags their first touch carried and the offer they came from. */
async function paidJobs(scope: BusinessScope, start: Date, end: Date) {
  return scope.tx
    .select({
      jobId: jobs.id,
      page: sql<string | null>`${jobs.firstTouch} ->> 'page'`,
      campaign: sql<string | null>`${jobs.firstTouch} ->> 'campaign'`,
      version: sql<string | null>`${jobs.firstTouch} ->> 'version'`,
      offerKey: jobs.offerKey,
    })
    .from(events)
    .innerJoin(jobs, and(eq(jobs.businessId, events.businessId), eq(jobs.id, events.jobId)))
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'invoice.paid'),
        gte(events.occurredAt, start),
        lt(events.occurredAt, end),
      ),
    )
    .groupBy(jobs.id, jobs.firstTouch, jobs.offerKey);
}

function groupPaid<T extends { jobId: string }>(
  rows: readonly T[],
  key: (row: T) => string | null,
  keepUnknown = true,
): GrowthPaidGroup[] {
  const groups = new Map<string, Set<string>>();
  for (const row of rows) {
    const name = key(row) ?? (keepUnknown ? 'unknown' : null);
    if (name === null) continue;
    groups.set(name, (groups.get(name) ?? new Set()).add(row.jobId));
  }
  return [...groups]
    .map(([group, ids]) => ({ group, paid: ids.size, jobIds: [...ids].sort() }))
    .sort((a, b) => b.paid - a.paid || a.group.localeCompare(b.group));
}

const day = (instant: string) => ukDay(new Date(instant));

/** Whether a handyman can work in an area: his base is within his radius of one of its districts. */
function serves(handyman: VettedHandyman, districts: readonly string[]): boolean {
  if (handyman.baseLatitude === null || handyman.baseLongitude === null) return false;
  const base = { latitude: handyman.baseLatitude, longitude: handyman.baseLongitude };
  return districts.some((district) => {
    const point = POSTCODE_DISTRICT_POINTS[district];
    return point !== undefined && distanceMiles(base, point) <= handyman.radiusMiles;
  });
}

/** Each trade's free days in each area over the next four weeks, summed over the handymen who hold it. */
export async function growthRoom(scope: BusinessScope, now: Date): Promise<GrowthRoom[]> {
  const areas = await readServiceAreas(scope);
  const from = ukDay(now);
  const rows = new Map<string, GrowthRoom>();
  for (const handyman of await vettedHandymen(scope, now)) {
    const trades = GROWTH_TRADES.filter((trade) => holdsTrade(handyman.skills, trade));
    const here = areas.filter((area) => serves(handyman, area.districts));
    if (!trades.length || !here.length) continue;
    // One read of his diary serves every trade and area he covers; the diary does not depend on either.
    const open = (
      await capacityOverDays(
        scope,
        { contractorPartyId: handyman.partyId, from, days: GROWTH_ROOM_DAYS },
        now,
      )
    ).filter(
      (capacity) =>
        capacity.offered &&
        Object.values(capacity.freeMinutes).reduce((sum, minutes) => sum + minutes, 0) >= GROWTH_ROOM_MINUTES,
    ).length;
    for (const area of here)
      for (const trade of trades) {
        const key = `${trade}\u0000${area.name}`;
        const row = rows.get(key) ?? { trade, area: area.name, freeDays: 0, handymen: 0 };
        row.freeDays += open;
        row.handymen += 1;
        rows.set(key, row);
      }
  }
  return [...rows.values()].sort((a, b) => a.area.localeCompare(b.area) || a.trade.localeCompare(b.trade));
}

/** The founder's latest verdicts, newest first, each with their reason. */
async function recentVerdicts(scope: BusinessScope): Promise<GrowthVerdictLine[]> {
  const rows = await scope.tx
    .select({
      id: growthDrafts.id,
      kind: growthDrafts.kind,
      state: growthDrafts.state,
      fields: growthDrafts.fields,
      decidedAt: growthDrafts.decidedAt,
    })
    .from(growthDrafts)
    .where(
      and(
        eq(growthDrafts.businessId, scope.businessId),
        inArray(growthDrafts.state, ['approved', 'changed', 'rejected']),
      ),
    )
    .orderBy(desc(growthDrafts.decidedAt))
    .limit(GROWTH_VERDICTS_READ);
  const lines: GrowthVerdictLine[] = [];
  for (const row of rows) {
    const [latest] = (await readGrowthDecisions(scope, row.id)).slice(-1);
    const fields = row.fields as Partial<PageDraftFields & OfferDraftFields>;
    lines.push({
      draftId: row.id,
      kind: row.kind,
      state: row.state as GrowthVerdictLine['state'],
      reason: latest?.rationale ?? null,
      decidedAt: row.decidedAt!.toISOString(),
      subject:
        row.kind === 'page'
          ? {
              trade: fields.trade ?? null,
              city: fields.city ?? null,
              suburb: fields.suburb ?? null,
              startDay: null,
              endDay: null,
            }
          : {
              trade: null,
              city: null,
              suburb: null,
              startDay: fields.startDay ?? null,
              endDay: fields.endDay ?? null,
            },
    });
  }
  return lines;
}

/** The skill's `read_growth` tool. */
export async function readGrowth(scope: BusinessScope, now: Date): Promise<GrowthRead> {
  const start = new Date(now.getTime() - GROWTH_PAID_WEEKS * 7 * DAY_MS);
  const paid = await paidJobs(scope, start, now);
  const offers = await readOffers(scope);
  const names = new Map(offers.offers.map((offer) => [offer.key, offer.name]));
  const line = (offer: (typeof offers.offers)[number]) => ({
    key: offer.key,
    name: offer.name,
    startDay: day(offer.start),
    endDay: ukDay(new Date(offerLastMoment(offer))),
  });
  const live = liveOffer(offers, now);
  return {
    asOf: now.toISOString(),
    paidByPage: groupPaid(paid, (row) => row.page),
    paidByCampaign: groupPaid(paid, (row) => row.campaign),
    pageTests: groupPaid(paid, (row) => row.version, false).flatMap((group) => {
      const parsed = parseWebsiteVersionToken(group.group);
      return parsed ? [{ ...group, test: parsed.test }] : [];
    }),
    paidByOffer: groupPaid(paid, (row) => row.offerKey, false).map((group) => ({
      ...group,
      name: names.get(group.group) ?? group.group,
    })),
    liveOffer: live ? line(live) : null,
    upcomingOffers: offers.offers
      .filter((offer) => Date.parse(offer.start) > now.getTime() && offerLastMoment(offer) > now.getTime())
      .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
      .map(line),
    searchConsole: null,
    verdicts: await recentVerdicts(scope),
    room: await growthRoom(scope, now),
  };
}

// ---------------------------------------------------------------- the weekly run

export interface GrowthWeekReport {
  status: 'off' | 'ran';
  drafted: { kind: 'page' | 'offer'; id: string }[];
  /** What code or the content checks kept from being drafted, one plain line each. */
  skipped: string[];
}

const pageIdentity = (trade: string, city: string, suburb: string | null) =>
  `${norm(trade)}|${norm(city)}|${norm(suburb ?? '')}`;

/** The figures that chose a page: what its trade and city brought in, and the room it has. */
function pageFigures(read: GrowthRead, room: GrowthRoom): GrowthFigure[] {
  const trade = slug(room.trade);
  const city = slug(room.area);
  const matching = (groups: readonly GrowthPaidGroup[], needsCity: boolean) => {
    const ids = new Set<string>();
    for (const group of groups) {
      const name = slug(group.group);
      if (name.includes(trade) && (!needsCity || name.includes(city)))
        group.jobIds.forEach((id) => ids.add(id));
    }
    return [...ids].sort();
  };
  const figures: GrowthFigure[] = [];
  const pages = matching(read.paidByPage, true);
  if (pages.length)
    figures.push({
      source: 'paid_jobs_by_page',
      label: `Paid jobs from ${room.trade.replace(/_/g, ' ')} pages in ${room.area}, last ${GROWTH_PAID_WEEKS} weeks`,
      value: pages.length,
      jobIds: pages,
    });
  const campaigns = matching(read.paidByCampaign, false);
  if (campaigns.length)
    figures.push({
      source: 'paid_jobs_by_campaign',
      label: `Paid jobs from ${room.trade.replace(/_/g, ' ')} campaigns, last ${GROWTH_PAID_WEEKS} weeks`,
      value: campaigns.length,
      jobIds: campaigns,
    });
  const test = read.pageTests.find((group) => group.paid > 0);
  if (test)
    figures.push({
      source: 'page_test',
      label: `Paid jobs on ${test.group} of the website test ${test.test}`,
      value: test.paid,
      jobIds: [...test.jobIds],
    });
  figures.push({
    source: 'diary_room',
    label: `Free ${room.trade.replace(/_/g, ' ')} days in ${room.area} over the next ${GROWTH_ROOM_DAYS} days`,
    value: room.freeDays,
    jobIds: [],
  });
  return figures;
}

const founderReasons = (verdicts: readonly GrowthVerdictLine[]) =>
  verdicts.flatMap((verdict) => (verdict.state === 'rejected' && verdict.reason ? [verdict.reason] : []));

/**
 * One week of the growth skill. `drafter` words what code chose; it is never called while the switch
 * is off, with no room, or for anything the founder has turned down.
 */
export async function runGrowthWeek(
  scope: BusinessScope,
  input: { now: Date; runOn: string; drafter: GrowthDrafter },
): Promise<GrowthWeekReport> {
  const { now, runOn, drafter } = input;
  if (!(await growthDraftingOn(scope))) return { status: 'off', drafted: [], skipped: [] };
  const report: GrowthWeekReport = { status: 'ran', drafted: [], skipped: [] };
  const read = await readGrowth(scope, now);
  const coverage = await growthCoverage(scope, now);
  const areas = await readServiceAreas(scope);
  const known = await scope.tx
    .select({
      kind: growthDrafts.kind,
      state: growthDrafts.state,
      fields: growthDrafts.fields,
      decidedAt: growthDrafts.decidedAt,
    })
    .from(growthDrafts)
    .where(eq(growthDrafts.businessId, scope.businessId));
  const waiting = await readWaitingGrowthDrafts(scope, now);
  const taken = (row: (typeof known)[number]) => row.state !== 'lapsed';
  const pageFields = (row: (typeof known)[number]) => row.fields as PageDraftFields;
  const offerFields = (row: (typeof known)[number]) => row.fields as OfferDraftFields;
  // A page already waiting, approved or turned down is never drafted again; a lapsed one may be.
  const pagesKnown = new Set(
    known
      .filter((row) => row.kind === 'page' && taken(row))
      .map((row) => pageIdentity(pageFields(row).trade, pageFields(row).city, pageFields(row).suburb)),
  );
  const rejectedPages = new Set(
    known
      .filter((row) => row.kind === 'page' && row.state === 'rejected')
      .map((row) => pageIdentity(pageFields(row).trade, pageFields(row).city, pageFields(row).suburb)),
  );
  const turnedDown = founderReasons(read.verdicts);

  // ---- a page: the trade and city with the most paid jobs, then the most room
  const rooms = read.room.filter(
    (room) =>
      room.freeDays > 0 &&
      areas.some((area) => norm(area.name) === norm(room.area)) &&
      coverage.coversTrade(room.trade) &&
      !pagesKnown.has(pageIdentity(room.trade, room.area, null)),
  );
  const scored = rooms
    .map((room) => {
      const figures = pageFigures(read, room);
      return {
        room,
        figures,
        score: figures.reduce((sum, f) => sum + (f.source === 'diary_room' ? 0 : f.value), 0),
      };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.room.freeDays - a.room.freeDays ||
        a.room.trade.localeCompare(b.room.trade) ||
        a.room.area.localeCompare(b.room.area),
    );
  const pick = scored[0];
  if (!pick)
    report.skipped.push('page: no trade has room in an area the business covers that is not already drafted');
  else {
    const brief: GrowthPageBrief = {
      trade: pick.room.trade,
      city: pick.room.area,
      places: areas.find((area) => norm(area.name) === norm(pick.room.area))?.places.slice(0, 20) ?? [],
      figures: pick.figures,
      turnedDown,
    };
    const fields = await drafter.draftPage(brief);
    if (!fields) report.skipped.push('page: the drafter wrote nothing');
    else if (
      fields.pageKind !== 'trade_city' ||
      fields.suburb !== null ||
      pageIdentity(fields.trade, fields.city, null) !== pageIdentity(pick.room.trade, pick.room.area, null) ||
      rejectedPages.has(pageIdentity(fields.trade, fields.city, fields.suburb))
    )
      report.skipped.push('page: the drafter wrote a page for a trade or place it was not given');
    else
      await save(
        scope,
        report,
        'page',
        { kind: 'page', fields },
        pick.figures,
        now,
        `growth.weekly:${runOn}:page:${pageIdentity(fields.trade, fields.city, null)}`,
      );
  }

  // ---- an offer: only when none is live or upcoming over the window, none waits, and none was turned down lately
  const start = addDays(ukDay(now), OFFER_LEAD_DAYS);
  const end = addDays(start, OFFER_LENGTH_DAYS - 1);
  const offerLines = [...(read.liveOffer ? [read.liveOffer] : []), ...read.upcomingOffers];
  const overlaps = offerLines.some((offer) => offer.startDay <= end && offer.endDay >= start);
  const coolingFrom = now.getTime() - GROWTH_OFFER_COOLDOWN_DAYS * DAY_MS;
  const coolingDown = known.some(
    (row) =>
      row.kind === 'offer' && row.state === 'rejected' && (row.decidedAt?.getTime() ?? 0) > coolingFrom,
  );
  const offerWaiting = waiting.some((draft) => draft.kind === 'offer');
  const freeDays = read.room.reduce((sum, room) => sum + room.freeDays, 0);
  if (offerWaiting) report.skipped.push('offer: one already waits for the founder');
  else if (overlaps) report.skipped.push('offer: an offer is live or upcoming over that window');
  else if (coolingDown) report.skipped.push('offer: the founder turned an offer down in the last four weeks');
  else if (freeDays === 0) report.skipped.push('offer: no trade has room in the diary');
  else {
    const earlier = read.paidByOffer;
    const figures: GrowthFigure[] = [
      ...(earlier.length && earlier[0]!.paid > 0
        ? [
            {
              source: 'paid_jobs_by_offer' as const,
              label: `Paid jobs from ${earlier[0]!.name}, last ${GROWTH_PAID_WEEKS} weeks`,
              value: earlier[0]!.paid,
              jobIds: [...earlier[0]!.jobIds],
            },
          ]
        : []),
      {
        source: 'diary_room',
        label: `Free days across all trades over the next ${GROWTH_ROOM_DAYS} days`,
        value: freeDays,
        jobIds: [],
      },
    ];
    const brief: GrowthOfferBrief = {
      startDay: start,
      endDay: end,
      figures,
      turnedDown,
      earlierNames: [
        ...new Set([
          ...offerLines.map((offer) => offer.name),
          ...known.filter((row) => row.kind === 'offer').map((row) => offerFields(row).name),
        ]),
      ],
    };
    const drafted = await drafter.draftOffer(brief);
    const repeat = (name: string) =>
      brief.earlierNames.some((earlierName) => norm(earlierName) === norm(name));
    if (!drafted) report.skipped.push('offer: the drafter wrote nothing');
    else if (repeat(drafted.name)) report.skipped.push('offer: the drafter repeated an earlier offer');
    else
      // Dates and snow are code's: the drafter words the offer, it does not choose when it runs.
      await save(
        scope,
        report,
        'offer',
        { kind: 'offer', fields: { ...drafted, startDay: start, endDay: end, snow: false } },
        figures,
        now,
        `growth.weekly:${runOn}:offer:${start}`,
      );
  }
  return report;
}

async function save(
  scope: BusinessScope,
  report: GrowthWeekReport,
  kind: 'page' | 'offer',
  draft: Parameters<typeof saveGrowthDraft>[1]['draft'],
  figures: GrowthFigure[],
  now: Date,
  idempotencyKey: string,
) {
  try {
    const { id } = await saveGrowthDraft(scope, {
      draft,
      reason: { figures },
      by: GROWTH_AGENT,
      now,
      idempotencyKey,
    });
    report.drafted.push({ kind, id });
  } catch (error) {
    if (!(error instanceof GrowthDraftRefusedError)) throw error;
    report.skipped.push(
      `${kind}: refused (${error.refusal})${error.problems.length ? `: ${error.problems.map((p) => p.message).join('; ')}` : ''}`,
    );
  }
}
