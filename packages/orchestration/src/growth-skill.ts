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
import { createHash } from 'node:crypto';
import {
  agentActor,
  genericOfferFields,
  GROWTH_OFFER_COOLDOWN_DAYS,
  GROWTH_PAID_WEEKS,
  SEARCH_CONSOLE_DAYS,
  POSTHOG_DAYS,
  GROWTH_IMPROVE_ENQUIRIES_PER_100,
  GROWTH_IMPROVE_MIN_VISITS,
  GROWTH_ROOM_DAYS,
  GROWTH_ROOM_MINUTES,
  GROWTH_TRADES,
  MAX_WAITING_GROWTH_DRAFTS,
  type GrowthCoverage,
  GROWTH_TRADE_JOBS,
  GROWTH_VERDICTS_READ,
  composePageFields,
  holdsTrade,
  liveOffer,
  offerLastMoment,
  offerNameProblem,
  parseWebsiteVersionToken,
  postHogCampaignKey,
  postHogCampaignTags,
  postHogPageKey,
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
  tradeClaimed,
  WEBSITE_SERVICE_SLUGS,
  websiteCampaignKey,
  websitePageKey,
  WEBSITE_SUBURB_SLUGS,
} from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  writeSetting,
  type BusinessScope,
  type Database,
  DuplicateEventError,
} from '@handy-os/db';
import { readGrowthDecisions, readOffers, readServiceAreas } from '@handy-os/desk';
import { lockOffers } from '@handy-os/quoting';
import {
  addDays,
  capacityOverDays,
  distanceMiles,
  lockCapacity,
  ukDay,
  ukInstant,
  vettedHandymen,
  type VettedHandyman,
} from '@handy-os/scheduling';
import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { latestSearchConsole } from './search-console';
import { latestVisits, postHogRefusedFor, publishedPagePaths, type RecordCounts } from './posthog';
import {
  GrowthDraftRefusedError,
  lockGrowth,
  readWaitingGrowthDrafts,
  saveGrowthDraft,
} from './growth-drafts';

const { events, growthDrafts, jobs, posthogReads, settings } = schema;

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
  // The weekly write holds this lock from its check of the switch to its save, so it never saves after an off.
  await lockGrowth(scope);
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

/**
 * The trade each website service page is for (null: no growth trade). It only rolls a page up to a trade
 * for a candidate; which pages and campaigns exist is the website's own list (`websitePageKey`).
 */
const SERVICE_TRADES: Readonly<Record<string, string | null>> = {
  handyman: null,
  'painter-decorator': 'painting',
  'gutter-cleaning': 'guttering',
  fencing: 'fencing',
  plasterer: 'plastering',
  'kitchen-fitting': 'kitchen_fitting',
  carpenter: 'carpentry',
  tiler: 'tiling',
  'bathroom-fitting': 'bathroom_fitting',
  landscaping: 'garden_maintenance',
  'pressure-washing': 'pressure_washing',
  decking: 'paving_decking',
  'fitted-wardrobes': 'carpentry',
  flooring: 'flooring',
  'artificial-grass': 'garden_maintenance',
  'garage-door': 'door_fitting',
  'roof-cleaning': 'pressure_washing',
  'loft-boarding': 'carpentry',
};
const isService = (part: string | undefined): part is string =>
  part !== undefined && Object.hasOwn(SERVICE_TRADES, part) && WEBSITE_SERVICE_SLUGS.includes(part);

type Areas = Awaited<ReturnType<typeof readServiceAreas>>;

/** The trade a page group (`<city>/<service>`) is for, when it is that city's service page itself. */
const servicePageOf = (group: string, city: string): string | null => {
  const [c, service, place] = group.split('/');
  return c === city && isService(service) && place === undefined ? SERVICE_TRADES[service]! : null;
};
/** The trade a campaign group (`<service>-<city>`) is for. */
const campaignTradeOf = (group: string, city: string): string | null => {
  if (!group.endsWith(`-${city}`)) return null;
  const service = group.slice(0, -city.length - 1);
  return isService(service) ? SERVICE_TRADES[service]! : null;
};

/**
 * Why the founder said no, as one of a few plain causes code chooses. The note is free text and may
 * carry a customer's words, so it is only ever matched, never copied: a model reads the cause, not it.
 * A cause is named only when the note objects (it says something is too much, wrong or the like) and
 * says exactly one thing; a note that merely mentions a subject ("keep the price as written"), sets one
 * thing against another, or denies one ("the price is fine, it starts too late") gets the neutral line,
 * since a keyword match there would assert a reason the founder did not give. The founder picks no cause
 * when they say no, so the note's wording is the only evidence there is.
 */
const CAUSES: readonly (readonly [RegExp, string])[] = [
  [/\b(?:too (?:like|similar)|same as|already|duplicate|repeat\w*)\b/i, 'it was too like another one'],
  [
    /£|\b(?:pric\w*|cheap\w*|discount\w*|expensive|cost\w*|free|money)\b/i,
    'it spoke of money in a way the founder did not want',
  ],
  [
    /\b(?:tone|wording|words?|sounds?|salesy|pushy|long|short|style|boring|flat)\b/i,
    'the wording was not right',
  ],
  [/\b(?:date|dates|time|timing|week|weeks|season|holiday|busy|soon|late|early)\b/i, 'the timing was wrong'],
  [/\b(?:area|areas|town|place|places|where|cover|covered|far|city|suburb)\b/i, 'the place was wrong'],
  [/\b(?:trade|trades|job|jobs|work|service|services)\b/i, 'the work was wrong'],
];
const CONTRAST =
  /n['’]t\b|\b(?:not|no|never|but|though|although|however|yet|except|otherwise|fine|ok|okay|good|great|nice|right)\b|[;,]/i;
const OBJECTION =
  /\b(?:too|wrong|bad|poor|unclear|confusing|unsuitable|overpriced|expensive|pushy|salesy|boring|flat|duplicate|repeat\w*|already|same)\b/i;
const NO_CAUSE = 'for a reason the founder gave in their own words';
export const causeOf = (note: string | null): string => {
  if (note === null || !note.trim()) return 'no reason was kept';
  if (CONTRAST.test(note) || !OBJECTION.test(note)) return NO_CAUSE;
  const matched = CAUSES.filter(([pattern]) => pattern.test(note));
  return matched.length === 1 ? matched[0]![1] : NO_CAUSE;
};

/**
 * What the founder decided, in a line code builds from the draft's own identity and, for a no, the
 * cause it chose. An approval or a change carries no cause: the audit line a change leaves is not a reason.
 */
export const verdictLine = (kind: 'page' | 'offer', state: string, subject: string, cause: string | null) =>
  `The founder ${state === 'rejected' ? 'turned down' : state === 'changed' ? 'changed' : 'approved'} the ${kind === 'page' ? 'page' : 'offer'} ${subject}${cause ? `: ${cause}` : ''}`;

/** A figure's label fits `GrowthFigure`'s limit whatever name it carries. */
const bounded = (label: string) => (label.length > 80 ? `${label.slice(0, 79)}…` : label);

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

/**
 * What the record counted on the PostHog keys over a read's own window, so a rate divides like by like:
 * enquiries are the jobs begun in it and paid jobs those with an `invoice.paid` in it, each keyed by the
 * job's first touch as the visits are (page, `source/medium/campaign`, page-test version).
 */
async function recordCounts(
  scope: BusinessScope,
  window: { windowStart: string; windowEnd: string },
): Promise<{ page: RecordCounts; campaign: RecordCounts; version: RecordCounts }> {
  const from = ukInstant(window.windowStart, '00:00');
  const to = ukInstant(addDays(window.windowEnd, 1), '00:00');
  const published = await publishedPagePaths(scope);
  const touch = {
    page: sql<string | null>`${jobs.firstTouch} ->> 'page'`,
    source: sql<string | null>`${jobs.firstTouch} ->> 'source'`,
    medium: sql<string | null>`${jobs.firstTouch} ->> 'medium'`,
    campaign: sql<string | null>`${jobs.firstTouch} ->> 'campaign'`,
    version: sql<string | null>`${jobs.firstTouch} ->> 'version'`,
  };
  const began = await scope.tx
    .select({ jobId: jobs.id, ...touch })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), gte(jobs.createdAt, from), lt(jobs.createdAt, to)));
  const paidIds = [...new Set((await paidJobs(scope, from, to)).map((row) => row.jobId))];
  const paidTouch = paidIds.length
    ? await scope.tx
        .select({ jobId: jobs.id, ...touch })
        .from(jobs)
        .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, paidIds)))
    : [];
  const keys = (rows: typeof began) => {
    const by = (key: (row: (typeof began)[number]) => string | null) => {
      const groups = new Map<string, Set<string>>();
      for (const row of rows) {
        const name = key(row);
        if (name !== null) groups.set(name, (groups.get(name) ?? new Set()).add(row.jobId));
      }
      return new Map([...groups].map(([name, ids]) => [name, ids.size]));
    };
    return {
      page: by((row) => postHogPageKey(row.page, published)),
      campaign: by((row) => postHogCampaignKey(postHogCampaignTags(row))),
      version: by((row) => (row.version && parseWebsiteVersionToken(row.version) ? row.version : null)),
    };
  };
  const enquiries = keys(began);
  const paidCounts = keys(paidTouch);
  return {
    page: { enquiries: enquiries.page, paid: paidCounts.page },
    campaign: { enquiries: enquiries.campaign, paid: paidCounts.campaign },
    version: { enquiries: enquiries.version, paid: paidCounts.version },
  };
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

/**
 * Who can work where, read once: each handyman who holds a growth trade and serves an area, with the
 * days in the next four weeks his diary can book a visit on. One read of a diary serves every trade,
 * area and date window that follows, so a plan never reads one twice. A handyman with no trade or no
 * area is not asked about his diary at all.
 */
export interface Eligible {
  areas: Areas;
  coverage: GrowthCoverage;
  handymen: { trades: string[]; areas: Areas; open: string[] }[];
}
async function eligibleSnapshot(scope: BusinessScope, now: Date): Promise<Eligible> {
  const areas = await readServiceAreas(scope);
  const vetted = await vettedHandymen(scope, now);
  const from = ukDay(now);
  const handymen: Eligible['handymen'] = [];
  for (const handyman of vetted) {
    const trades = GROWTH_TRADES.filter((trade) => holdsTrade(handyman.skills, trade));
    const here = areas.filter((area) => serves(handyman, area.districts));
    if (!trades.length || !here.length) continue;
    const open = (
      await capacityOverDays(
        scope,
        { contractorPartyId: handyman.partyId, from, days: GROWTH_ROOM_DAYS },
        now,
      )
    )
      // One slot must hold a visit: free minutes split across two slots cannot be booked.
      .filter(
        (capacity) =>
          capacity.offered &&
          Object.values(capacity.freeMinutes).some((minutes) => minutes >= GROWTH_ROOM_MINUTES),
      )
      .map((capacity) => capacity.day);
    handymen.push({ trades, areas: here, open });
  }
  const held = vetted.map((handyman) => handyman.skills);
  return {
    areas,
    coverage: { areas, coversTrade: (trade) => held.some((skills) => holdsTrade(skills, trade)) },
    handymen,
  };
}

/** Each trade's free days in each area, summed over the handymen who hold it and work there. */
function roomOf(snapshot: Eligible): GrowthRoom[] {
  const rows = new Map<string, GrowthRoom>();
  for (const handyman of snapshot.handymen)
    for (const area of handyman.areas)
      for (const trade of handyman.trades) {
        const key = `${trade}\u0000${area.name}`;
        const row = rows.get(key) ?? { trade, area: area.name, freeDays: 0, handymen: 0 };
        row.freeDays += handyman.open.length;
        row.handymen += 1;
        rows.set(key, row);
      }
  return [...rows.values()].sort((a, b) => a.area.localeCompare(b.area) || a.trade.localeCompare(b.trade));
}

/** Each trade's free days in each area over the next four weeks. */
export async function growthRoom(scope: BusinessScope, now: Date): Promise<GrowthRoom[]> {
  return roomOf(await eligibleSnapshot(scope, now));
}

/**
 * The room an offer running `from` to `to` has, sliced from the same diary read: each handyman-day with
 * a bookable slot once. The offer's words are code's and name no trade or place, so a count is all it needs.
 */
function offerFreeDays(snapshot: Eligible, from: string, to: string): number {
  let freeDays = 0;
  for (const handyman of snapshot.handymen) {
    if (!handyman.trades.some((trade) => snapshot.coverage.coversTrade(trade))) continue;
    freeDays += handyman.open.filter((d) => d >= from && d <= to).length;
  }
  return freeDays;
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
    const fields = row.fields as Partial<PageDraftFields & OfferDraftFields>;
    // Only a no has a cause, so only a no's note is read.
    const note =
      row.state === 'rejected'
        ? ((await readGrowthDecisions(scope, row.id)).slice(-1)[0]?.rationale ?? null)
        : null;
    lines.push({
      draftId: row.id,
      kind: row.kind,
      state: row.state as GrowthVerdictLine['state'],
      reason: verdictLine(
        row.kind,
        row.state,
        row.kind === 'page'
          ? `for ${fields.trade ?? 'a trade'} in ${[fields.suburb, fields.city].filter(Boolean).join(', ') || 'a place'}`
          : `for ${fields.startDay ?? 'a start'} to ${fields.endDay ?? 'an end'}`,
        row.state === 'rejected' ? causeOf(note) : null,
      ),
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

/** An offer's opaque reference: a hash of its key, so the founder's typed name never has to travel. */
export const offerRef = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 12);

/** The skill's `read_growth` tool. The prompt-only verdict history is left out when `verdicts` is false. */
export async function readGrowth(
  scope: BusinessScope,
  now: Date,
  snapshot?: Eligible,
  options: { verdicts?: boolean } = {},
): Promise<GrowthRead> {
  const start = new Date(now.getTime() - GROWTH_PAID_WEEKS * 7 * DAY_MS);
  const paid = await paidJobs(scope, start, now);
  const eligible = snapshot ?? (await eligibleSnapshot(scope, now));
  const offers = await readOffers(scope);
  const labelOf = (offer: (typeof offers.offers)[number]) =>
    `the offer of ${day(offer.start)} to ${ukDay(new Date(offerLastMoment(offer)))}`;
  const labels = new Map(offers.offers.map((offer) => [offerRef(offer.key), labelOf(offer)]));
  const line = (offer: (typeof offers.offers)[number]) => ({
    ref: offerRef(offer.key),
    label: labelOf(offer),
    startDay: day(offer.start),
    endDay: ukDay(new Date(offerLastMoment(offer))),
  });
  const live = liveOffer(offers, now);
  return {
    asOf: now.toISOString(),
    paidByPage: groupPaid(paid, (row) => websitePageKey(row.page)),
    paidByCampaign: groupPaid(paid, (row) => websiteCampaignKey(row.campaign)),
    pageTests: groupPaid(paid, (row) => row.version, false).flatMap((group) => {
      const parsed = parseWebsiteVersionToken(group.group);
      return parsed ? [{ ...group, test: parsed.test }] : [];
    }),
    paidByOffer: groupPaid(paid, (row) => (row.offerKey ? offerRef(row.offerKey) : null), false).map(
      (group) => ({ ...group, label: labels.get(group.group) ?? 'an earlier offer' }),
    ),
    liveOffer: live ? line(live) : null,
    upcomingOffers: offers.offers
      .filter((offer) => Date.parse(offer.start) > now.getTime() && offerLastMoment(offer) > now.getTime())
      .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
      .map(line),
    searchConsole: await latestSearchConsole(scope),
    visits: await latestVisits(scope, (window) => recordCounts(scope, window)),
    verdicts: options.verdicts === false ? [] : await recentVerdicts(scope),
    room: roomOf(eligible),
  };
}

// ---------------------------------------------------------------- the weekly run

export interface GrowthWeekReport {
  status: 'off' | 'ran';
  drafted: { kind: 'page' | 'offer'; id: string }[];
  /** Pages code proposes improving before any new page is drafted in their city: many visits, few enquiries. */
  improve: { page: string; visits: number; enquiries: number }[];
  /** What code or the content checks kept from being drafted, one plain line each. */
  skipped: string[];
}

const pageIdentity = (trade: string, city: string, suburb: string | null) =>
  `${norm(trade)}|${norm(city)}|${norm(suburb ?? '')}`;

/**
 * How often searches for a trade in a city showed one of our pages that is not the city's own page for
 * that trade (impressions, from the latest Search Console read). A query counts when it names the trade
 * and the city; a page showing for it counts only when it is not `<city>/<service>` or a suburb page of
 * that service for the trade. Counts only; the query's words go no further than this function.
 */
function unservedSearches(read: GrowthRead, room: GrowthRoom): number {
  const searched = read.searchConsole;
  if (!searched) return 0;
  const city = slug(room.area);
  const own = (page: string) => {
    const [c, service] = page.split('/');
    return c === city && isService(service) && SERVICE_TRADES[service] === room.trade;
  };
  const cityWords = norm(room.area);
  let impressions = 0;
  for (const row of searched.rows)
    if (norm(row.query).includes(cityWords) && tradeClaimed(row.query, room.trade) && !own(row.page))
      impressions += row.impressions;
  return impressions;
}

/**
 * The figures that chose a page, from exact identities: the read's service pages and campaigns of this
 * candidate's city whose service is for its trade, and the page-test versions only as far as the jobs
 * that landed on this candidate's pages. A job counts once.
 */
export function pageFigures(
  read: GrowthRead,
  room: GrowthRoom,
): { figures: GrowthFigure[]; distinct: number; searches: number } {
  const trade = room.trade.replace(/_/g, ' ');
  // The groups stay as the read keeps them; this candidate's trade is rolled up here, from its own city's pages.
  const city = slug(room.area);
  const pageIds = new Set<string>();
  for (const group of read.paidByPage)
    if (servicePageOf(group.group, city) === room.trade) group.jobIds.forEach((id) => pageIds.add(id));
  const campaignIds = new Set<string>();
  for (const group of read.paidByCampaign)
    if (campaignTradeOf(group.group, city) === room.trade) group.jobIds.forEach((id) => campaignIds.add(id));
  const figures: GrowthFigure[] = [];
  if (pageIds.size)
    figures.push({
      source: 'paid_jobs_by_page',
      label: bounded(`Paid jobs from ${trade} pages in ${room.area}, last ${GROWTH_PAID_WEEKS} weeks`),
      value: pageIds.size,
      jobIds: [...pageIds].sort(),
    });
  if (campaignIds.size)
    figures.push({
      source: 'paid_jobs_by_campaign',
      label: bounded(`Paid jobs from ${trade} campaigns, last ${GROWTH_PAID_WEEKS} weeks`),
      value: campaignIds.size,
      jobIds: [...campaignIds].sort(),
    });
  const tests = read.pageTests
    .map((group) => ({ ...group, ids: group.jobIds.filter((id) => pageIds.has(id)) }))
    .filter((group) => group.ids.length > 0)
    .sort((a, b) => b.ids.length - a.ids.length || a.group.localeCompare(b.group));
  const test = tests[0];
  if (test)
    figures.push({
      source: 'page_test',
      label: bounded(`Paid jobs on ${test.group} of the website test ${test.test}`),
      value: test.ids.length,
      jobIds: test.ids,
    });
  const searches = unservedSearches(read, room);
  if (searches > 0)
    figures.push({
      source: 'search_console',
      label: bounded(
        `Searches for ${trade} in ${room.area} that showed our pages but not a ${trade} page for ${room.area}, last ${SEARCH_CONSOLE_DAYS} days`,
      ),
      value: searches,
      jobIds: [],
    });
  figures.push({
    source: 'diary_room',
    label: bounded(`Free ${trade} days in ${room.area} over the next ${GROWTH_ROOM_DAYS} days`),
    value: room.freeDays,
    jobIds: [],
  });
  return { figures, distinct: new Set([...pageIds, ...campaignIds]).size, searches };
}

/** The founder's own reasons for a no, as the models read them back. */
const founderReasons = (verdicts: readonly GrowthVerdictLine[]) =>
  verdicts.flatMap((verdict) => (verdict.state === 'rejected' && verdict.reason ? [verdict.reason] : []));

/** The stable receipt of a week's draft of one kind: the same on every replay, whatever was chosen. */
const receipt = (runOn: string, kind: 'page' | 'offer') => `growth.weekly:${runOn}:${kind}`;

async function alreadyDrafted(scope: BusinessScope, runOn: string, kind: 'page' | 'offer') {
  const [row] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.idempotencyKey, `growth_draft.saved:${receipt(runOn, kind)}`),
      ),
    )
    .limit(1);
  return row !== undefined;
}

type GrowthImprove = { page: string; visits: number; enquiries: number };

/**
 * The website pages the latest PostHog read shows many visits and few enquiries on, most visits first. Code
 * decides it from counts alone: a page people reach and do not ask from is worth improving before another
 * page in its city is written.
 */
export function pagesToImprove(read: Pick<GrowthRead, 'visits'>, runOn: string): GrowthImprove[] {
  // Only the read made for this week's run counts: an older one is not this week's traffic.
  if (read.visits?.runOn !== runOn) return [];
  return read.visits.byPage
    .filter(
      (group) =>
        group.visits >= GROWTH_IMPROVE_MIN_VISITS &&
        group.enquiries * 100 < GROWTH_IMPROVE_ENQUIRIES_PER_100 * group.visits &&
        // A city's own page or one beneath it: the only pages a city rule can be about.
        Object.hasOwn(WEBSITE_SUBURB_SLUGS, group.group.split('/')[0]!),
    )
    .map((group) => ({ page: group.group, visits: group.visits, enquiries: group.enquiries }));
}

interface PagePlan {
  room: GrowthRoom;
  brief: GrowthPageBrief;
  figures: GrowthFigure[];
  /** The chosen trade and area alone: the page's words may speak of nothing else the business covers. */
  coverage: GrowthCoverage;
}
interface OfferPlan {
  start: string;
  end: string;
  brief: GrowthOfferBrief;
  figures: GrowthFigure[];
  /** Names of earlier offers, kept for the repeat check and never sent to a model. */
  earlierNames: string[];
}
interface WeekPlan {
  improve: GrowthImprove[];
  page: PagePlan | null;
  offer: OfferPlan | null;
  skipped: string[];
}

/**
 * What the week may draft, read now: code decides first. Null while the switch is off. Run once to
 * choose and again, in the write, to confirm the choice still stands.
 */
async function planGrowthWeek(
  scope: BusinessScope,
  now: Date,
  runOn: string,
  options: { offerDays?: { start: string; end: string }; verdicts?: boolean } = {},
): Promise<WeekPlan | null> {
  if (!(await growthDraftingOn(scope))) return null;
  const plan: WeekPlan = { improve: [], page: null, offer: null, skipped: [] };
  const waiting = await readWaitingGrowthDrafts(scope, now);
  // Code decides first: no words are asked for a place that is not there. The write-time limit still holds for races.
  let places = MAX_WAITING_GROWTH_DRAFTS - waiting.length;
  const pageDone = await alreadyDrafted(scope, runOn, 'page');
  const offerDone = await alreadyDrafted(scope, runOn, 'offer');
  const offerWaits = waiting.some((draft) => draft.kind === 'offer');
  if ((pageDone || places <= 0) && (offerDone || places <= 0 || offerWaits)) {
    // Nothing can be drafted, so no diary is read.
    plan.skipped.push(
      pageDone ? 'page: already drafted this week' : 'page: three drafts already wait for the founder',
      offerDone
        ? 'offer: already drafted this week'
        : places <= 0
          ? 'offer: no place is left for the founder to answer one'
          : 'offer: one already waits for the founder',
    );
    return plan;
  }
  const eligible = await eligibleSnapshot(scope, now);
  const { coverage, areas } = eligible;
  const read = await readGrowth(scope, now, eligible, { verdicts: options.verdicts });
  const known = await scope.tx
    .select({
      kind: growthDrafts.kind,
      state: growthDrafts.state,
      fields: growthDrafts.fields,
      decidedAt: growthDrafts.decidedAt,
    })
    .from(growthDrafts)
    .where(eq(growthDrafts.businessId, scope.businessId));
  const taken = (row: (typeof known)[number]) => row.state !== 'lapsed';
  const pageFields = (row: (typeof known)[number]) => row.fields as PageDraftFields;
  const offerFields = (row: (typeof known)[number]) => row.fields as OfferDraftFields;
  // A page already waiting, approved or turned down is never drafted again; a lapsed one may be.
  const pagesKnown = new Set(
    known
      .filter((row) => row.kind === 'page' && taken(row))
      .map((row) => pageIdentity(pageFields(row).trade, pageFields(row).city, pageFields(row).suburb)),
  );
  const turnedDown = founderReasons(read.verdicts);

  // ---- a page: the trade and city with the most searches that showed no page of its own, then the most distinct paid jobs, then the most room
  if (pageDone) plan.skipped.push('page: already drafted this week');
  else if (places <= 0) plan.skipped.push('page: three drafts already wait for the founder');
  else {
    // Code decides first: a city with a page people visit and do not ask from is improved before it gets another page.
    plan.improve = pagesToImprove(read, runOn);
    const improving = new Set(plan.improve.map((item) => item.page.split('/')[0]!));
    for (const item of plan.improve)
      plan.skipped.push(
        `page: improve ${item.page} first (${item.visits} visits, ${item.enquiries} enquiries in ${POSTHOG_DAYS} days) before a new page in ${item.page.split('/')[0]}`,
      );
    const rooms = read.room.filter(
      (room) =>
        room.freeDays > 0 &&
        !improving.has(slug(room.area)) &&
        areas.some((area) => norm(area.name) === norm(room.area)) &&
        coverage.coversTrade(room.trade) &&
        !pagesKnown.has(pageIdentity(room.trade, room.area, null)),
    );
    const pick = rooms
      .map((room) => ({ room, ...pageFigures(read, room) }))
      .sort(
        (a, b) =>
          b.searches - a.searches ||
          b.distinct - a.distinct ||
          b.room.freeDays - a.room.freeDays ||
          a.room.trade.localeCompare(b.room.trade) ||
          a.room.area.localeCompare(b.room.area),
      )[0];
    if (!pick)
      plan.skipped.push('page: no trade has room in an area the business covers that is not already drafted');
    else {
      places -= 1;
      const own = areas.find((area) => norm(area.name) === norm(pick.room.area));
      const ownNames = new Set([own?.name, ...(own?.places ?? [])].map((name) => norm(name ?? '')));
      plan.page = {
        room: pick.room,
        figures: pick.figures,
        coverage: {
          areas: own ? [own] : [],
          coversTrade: (trade) => trade === pick.room.trade,
          withoutRoom: areas
            .flatMap((area) => [area.name, ...area.places])
            .filter((name) => !ownNames.has(norm(name))),
        },
        brief: {
          trade: pick.room.trade,
          jobs: [...(GROWTH_TRADE_JOBS[pick.room.trade] ?? [])],
          city: pick.room.area,
          places: areas.find((area) => norm(area.name) === norm(pick.room.area))?.places.slice(0, 20) ?? [],
          figures: pick.figures,
          turnedDown,
        },
      };
    }
  }

  // ---- an offer: none live or upcoming over the window, none waiting, none turned down lately, room on its dates
  const start = options.offerDays?.start ?? addDays(ukDay(now), OFFER_LEAD_DAYS);
  const end = options.offerDays?.end ?? addDays(start, OFFER_LENGTH_DAYS - 1);
  const offerLines = [...(read.liveOffer ? [read.liveOffer] : []), ...read.upcomingOffers];
  const offerNames = (await readOffers(scope)).offers.map((offer) => offer.name);
  const overlaps = offerLines.some((offer) => offer.startDay <= end && offer.endDay >= start);
  const coolingFrom = now.getTime() - GROWTH_OFFER_COOLDOWN_DAYS * DAY_MS;
  const coolingDown = known.some(
    (row) =>
      row.kind === 'offer' && row.state === 'rejected' && (row.decidedAt?.getTime() ?? 0) > coolingFrom,
  );
  if (offerDone) plan.skipped.push('offer: already drafted this week');
  else if (places <= 0) plan.skipped.push('offer: no place is left for the founder to answer one');
  else if (offerWaits) plan.skipped.push('offer: one already waits for the founder');
  else if (overlaps) plan.skipped.push('offer: an offer is live or upcoming over that window');
  else if (coolingDown) plan.skipped.push('offer: the founder turned an offer down in the last four weeks');
  else {
    const freeDays = offerFreeDays(eligible, start, end);
    if (freeDays === 0) plan.skipped.push('offer: no handyman has room on the offer’s dates');
    else {
      const earlier = read.paidByOffer;
      const figures: GrowthFigure[] = [
        ...(earlier.length && earlier[0]!.paid > 0
          ? [
              {
                source: 'paid_jobs_by_offer' as const,
                label: bounded(`Paid jobs from ${earlier[0]!.label}, last ${GROWTH_PAID_WEEKS} weeks`),
                value: earlier[0]!.paid,
                jobIds: [...earlier[0]!.jobIds],
              },
            ]
          : []),
        {
          source: 'diary_room',
          label: bounded(`Free handyman days on the offer’s dates, ${start} to ${end}`),
          value: freeDays,
          jobIds: [],
        },
      ];
      plan.offer = {
        start,
        end,
        figures,
        brief: { startDay: start, endDay: end, figures, turnedDown },
        earlierNames: [
          ...new Set([
            ...offerNames,
            ...known.filter((row) => row.kind === 'offer' && taken(row)).map((row) => offerFields(row).name),
          ]),
        ],
      };
    }
  }
  return plan;
}

/**
 * One week of the growth skill. `drafter` words what code chose; it is never called while the switch
 * is off, with no room, or for anything the founder has turned down. The choosing and the writing are
 * two short transactions with the model calls between them, so no transaction waits on a model; the
 * write confirms the switch, the choice and the queue's claim again, and each kind of draft has one
 * receipt per business and week, so a replay drafts nothing twice. A run that has nothing to save
 * (the switch off, both receipts won, no words back) ends before it takes a diary lock.
 */
export async function runGrowthWeek(
  db: Database,
  business: { businessId: string },
  input: {
    now: Date;
    runOn: string;
    drafter: GrowthDrafter;
    /** Locks and checks the queue's claim in the transaction that writes. */
    assertCurrent?: (scope: BusinessScope) => Promise<void>;
    /** The time once the locks are held: the booking cutoff of the room that stands at the save. */
    clock?: () => Date;
  },
): Promise<GrowthWeekReport> {
  const { now, runOn, drafter } = input;
  const plan = await withBusiness(db, business, (scope) => planGrowthWeek(scope, now, runOn));
  if (!plan)
    // Switched off: nothing is drafted or worded, but the week's proposal and PostHog's refusal are still on the record.
    return withBusiness(db, business, async (scope) => {
      await lockGrowth(scope);
      await input.assertCurrent?.(scope);
      const visits = await latestVisits(scope, (window) => recordCounts(scope, window));
      const improve = pagesToImprove({ visits }, runOn);
      if (improve.length) await recordImprovements(scope, improve, runOn, now);
      return { status: 'off' as const, drafted: [], improve, skipped: await refusalLine(scope, runOn) };
    });
  const pageWords = plan.page ? await drafter.draftPage(plan.page.brief) : null;
  const offerWords = plan.offer ? await drafter.draftOffer(plan.offer.brief) : null;

  return withBusiness(db, business, async (scope) => {
    // The growth lock fences the switch and the other growth writes. Nothing is held while the model words them.
    await lockGrowth(scope);
    await input.assertCurrent?.(scope);
    // The proposal is kept on the record, so it is not lost with the report.
    if (plan.improve.length) await recordImprovements(scope, plan.improve, runOn, now);
    const report: GrowthWeekReport = {
      status: 'ran',
      drafted: [],
      improve: plan.improve,
      skipped: [...plan.skipped, ...(await refusalLine(scope, runOn))],
    };
    if (!(await growthDraftingOn(scope)))
      return { status: 'off', drafted: [], improve: plan.improve, skipped: report.skipped };
    const toPage = plan.page && pageWords && !(await alreadyDrafted(scope, runOn, 'page'));
    const toOffer = plan.offer && offerWords && !(await alreadyDrafted(scope, runOn, 'offer'));
    if (plan.page && !pageWords) report.skipped.push('page: the drafter wrote nothing');
    if (plan.offer && !offerWords) report.skipped.push('offer: the drafter wrote nothing');
    if (!toPage && !toOffer) return report;

    // The capacity locks fence every booking, block and change to a diary or to the settings, profiles,
    // vetting and roles the room is read from, so the room read below is the room standing at commit.
    // The growth lock, then the Offers lock, the order an approval takes them in, then the capacity locks: a
    // manual Offers save in the model's gap is read below or waits, and the clock is read after every lock
    // that can wait.
    if (toOffer) await lockOffers(scope);
    const at = await lockCapacity(scope, () => input.clock?.() ?? now);
    const fresh = await planGrowthWeek(scope, at, runOn, {
      offerDays: plan.offer ? { start: plan.offer.start, end: plan.offer.end } : undefined,
      verdicts: false,
    });
    if (!fresh) return { status: 'off', drafted: [], improve: plan.improve, skipped: report.skipped };

    if (toPage) {
      const chosen = plan.page!;
      // The page's words are code's, composed from the trade's reviewed work; the drafter only picks which to lead with.
      const pageFields = composePageFields(chosen.room.trade, chosen.room.area, pageWords!.lead);
      const still =
        fresh.page &&
        pageIdentity(fresh.page.room.trade, fresh.page.room.area, null) ===
          pageIdentity(chosen.room.trade, chosen.room.area, null);
      if (!still) report.skipped.push('page: no longer eligible when the words came back');
      else if (!pageFields) report.skipped.push('page: the drafter chose none of the work the trade covers');
      else
        await save(
          scope,
          report,
          'page',
          { kind: 'page', fields: pageFields },
          fresh.page!.figures,
          at,
          runOn,
          fresh.page!.coverage,
        );
    }

    if (toOffer) {
      const chosen = plan.offer!;
      const still = fresh.offer && fresh.offer.start === chosen.start && fresh.offer.end === chosen.end;
      const repeat = (name: string) =>
        fresh.offer!.earlierNames.some((earlierName) => norm(earlierName) === norm(name));
      const problem = offerNameProblem(offerWords.name);
      if (!still) report.skipped.push('offer: no longer eligible when the words came back');
      else if (problem) report.skipped.push(`offer: the drafter's name was refused: ${problem}`);
      else if (repeat(offerWords.name)) report.skipped.push('offer: the drafter repeated an earlier offer');
      else
        // The words, the dates and snow are code's: the drafter only names the offer.
        await save(
          scope,
          report,
          'offer',
          { kind: 'offer', fields: genericOfferFields(offerWords.name, chosen.start, chosen.end) },
          fresh.offer!.figures,
          at,
          runOn,
        );
    }
    return report;
  });
}

/** The one line the week's report carries when PostHog refused the key, so the founder hears of it there. */
async function refusalLine(scope: BusinessScope, runOn: string): Promise<string[]> {
  return (await postHogRefusedFor(scope, runOn))
    ? ['PostHog refused the read key this week, so the visit counts are missing until a working key is added']
    : [];
}

async function recordImprovements(
  scope: BusinessScope,
  improve: readonly GrowthImprove[],
  runOn: string,
  now: Date,
) {
  const [read] = await scope.tx
    .select({ id: posthogReads.id })
    .from(posthogReads)
    .where(
      and(
        eq(posthogReads.businessId, scope.businessId),
        eq(posthogReads.runOn, runOn),
        eq(posthogReads.state, 'read'),
      ),
    );
  if (!read) return;
  for (const item of improve)
    try {
      await appendEvent(scope, {
        type: 'growth.page_improvement_proposed',
        actor: GROWTH_AGENT,
        subjectId: read.id,
        payload: { page: item.page, visits: item.visits, enquiries: item.enquiries },
        idempotencyKey: `growth.page_improvement_proposed:${runOn}:${item.page}`,
        occurredAt: now,
      });
    } catch (error) {
      // A second run of the same week, a retry or a redelivery, finds the proposal already recorded.
      if (!(error instanceof DuplicateEventError)) throw error;
    }
}

async function save(
  scope: BusinessScope,
  report: GrowthWeekReport,
  kind: 'page' | 'offer',
  draft: Parameters<typeof saveGrowthDraft>[1]['draft'],
  figures: GrowthFigure[],
  now: Date,
  runOn: string,
  coverage?: GrowthCoverage,
) {
  try {
    const { id } = await saveGrowthDraft(scope, {
      draft,
      reason: { figures },
      by: GROWTH_AGENT,
      now,
      idempotencyKey: receipt(runOn, kind),
      coverage,
    });
    report.drafted.push({ kind, id });
  } catch (error) {
    if (!(error instanceof GrowthDraftRefusedError)) throw error;
    report.skipped.push(
      `${kind}: refused (${error.refusal})${error.problems.length ? `: ${error.problems.map((p) => p.message).join('; ')}` : ''}`,
    );
  }
}
