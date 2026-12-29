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
  MAX_WAITING_GROWTH_DRAFTS,
  type GrowthCoverage,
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
import { schema, withBusiness, writeSetting, type BusinessScope, type Database } from '@handy-os/db';
import { readGrowthDecisions, readOffers, readServiceAreas } from '@handy-os/desk';
import {
  addDays,
  capacityOverDays,
  distanceMiles,
  lockCapacity,
  ukDay,
  vettedHandymen,
  type VettedHandyman,
} from '@handy-os/scheduling';
import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import {
  GrowthDraftRefusedError,
  lockGrowth,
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
 * The website's service pages and the trade each is for (null: no growth trade). A closed list, so the
 * only words a page or campaign group can carry are these, the business's service areas and their places.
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
  part !== undefined && Object.hasOwn(SERVICE_TRADES, part);

type Areas = Awaited<ReturnType<typeof readServiceAreas>>;

/**
 * What a visitor's first page was, as an identity the website and the business own: `home`, `<city>`,
 * `<city>/<service>` or `<city>/<service>/<place>`, each part one of its own. Anything else, what the
 * visitor typed included, is unknown and never carried into the read.
 */
const pageKey = (path: string | null, areas: Areas): string | null => {
  if (path === '/') return 'home';
  const [city, service, place, ...rest] = (path ?? '').split('/').filter(Boolean);
  const area = areas.find((a) => slug(a.name) === city);
  if (!city || !area || rest.length) return null;
  if (service === undefined) return city;
  if (!isService(service)) return null;
  if (place === undefined) return `${city}/${service}`;
  return area.places.some((name) => slug(name) === place) ? `${city}/${service}/${place}` : null;
};
/** A campaign the website's links carry: `<service>-<city>`, or `<city>`; anything else is unknown. */
const campaignKey = (campaign: string | null, areas: Areas): string | null => {
  if (!campaign) return null;
  return areas.some((area) => {
    const city = slug(area.name);
    return (
      campaign === city || (campaign.endsWith(`-${city}`) && isService(campaign.slice(0, -city.length - 1)))
    );
  })
    ? campaign
    : null;
};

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
const causeOf = (note: string | null): string =>
  note === null || !note.trim()
    ? 'no reason was kept'
    : (CAUSES.find(([pattern]) => pattern.test(note))?.[1] ?? 'for another reason');

/**
 * What the founder decided, in a line code builds from the draft's own identity and the cause it
 * chose for a no. Approvals carry no cause: the founder's yes is the reason.
 */
const verdictLine = (kind: 'page' | 'offer', state: string, subject: string, cause: string | null) =>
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
 * a bookable slot once. What the offer's words may speak of is a trade and a place together, so it is
 * the covered trades and areas only when every trade of those has room in every one of those areas;
 * otherwise the offer's words name none, and any place the business covers without room is refused by name.
 */
function offerRoom(
  snapshot: Eligible,
  from: string,
  to: string,
): { freeDays: number; coverage: GrowthCoverage } {
  const pairs = new Set<string>();
  const trades = new Set<string>();
  const roomy = new Set<string>();
  let freeDays = 0;
  for (const handyman of snapshot.handymen) {
    const open = handyman.open.filter((d) => d >= from && d <= to).length;
    if (open === 0) continue;
    const works = handyman.trades.filter((trade) => snapshot.coverage.coversTrade(trade));
    freeDays += open;
    for (const trade of works) {
      trades.add(trade);
      for (const area of handyman.areas) {
        roomy.add(area.name);
        pairs.add(`${trade}\u0000${area.name}`);
      }
    }
  }
  const everyPair = pairs.size === trades.size * roomy.size;
  const named = everyPair ? snapshot.areas.filter((area) => roomy.has(area.name)) : [];
  const kept = new Set(named.flatMap((area) => [area.name, ...area.places]));
  return {
    freeDays,
    coverage: {
      areas: named,
      coversTrade: (trade) => everyPair && trades.has(trade),
      withoutRoom: snapshot.areas.flatMap((area) => [area.name, ...area.places]).filter((n) => !kept.has(n)),
    },
  };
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
    const [latest] = (await readGrowthDecisions(scope, row.id)).slice(-1);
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
        row.state === 'approved' ? null : causeOf(latest?.rationale ?? null),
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

/** The skill's `read_growth` tool. */
export async function readGrowth(scope: BusinessScope, now: Date, snapshot?: Eligible): Promise<GrowthRead> {
  const start = new Date(now.getTime() - GROWTH_PAID_WEEKS * 7 * DAY_MS);
  const paid = await paidJobs(scope, start, now);
  const eligible = snapshot ?? (await eligibleSnapshot(scope, now));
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
    paidByPage: groupPaid(paid, (row) => pageKey(row.page, eligible.areas)),
    paidByCampaign: groupPaid(paid, (row) => campaignKey(row.campaign, eligible.areas)),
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
    room: roomOf(eligible),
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

/**
 * The figures that chose a page, from exact identities: the read's service pages and campaigns of this
 * candidate's city whose service is for its trade, and the page-test versions only as far as the jobs
 * that landed on this candidate's pages. A job counts once.
 */
export function pageFigures(
  read: GrowthRead,
  room: GrowthRoom,
): { figures: GrowthFigure[]; distinct: number } {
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
  figures.push({
    source: 'diary_room',
    label: bounded(`Free ${trade} days in ${room.area} over the next ${GROWTH_ROOM_DAYS} days`),
    value: room.freeDays,
    jobIds: [],
  });
  return { figures, distinct: new Set([...pageIds, ...campaignIds]).size };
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

interface PagePlan {
  room: GrowthRoom;
  brief: GrowthPageBrief;
  figures: GrowthFigure[];
}
interface OfferPlan {
  start: string;
  end: string;
  /** The trades and places with a bookable slot on the offer's dates: all its words may speak of. */
  coverage: GrowthCoverage;
  brief: GrowthOfferBrief;
  figures: GrowthFigure[];
}
interface WeekPlan {
  page: PagePlan | null;
  offer: OfferPlan | null;
  skipped: string[];
}

/**
 * What the week may draft, read now: code decides first. Null while the switch is off. Run once to
 * choose and again, in the write, to confirm the choice still stands.
 */
async function planGrowthWeek(scope: BusinessScope, now: Date, runOn: string): Promise<WeekPlan | null> {
  if (!(await growthDraftingOn(scope))) return null;
  const plan: WeekPlan = { page: null, offer: null, skipped: [] };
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
  const read = await readGrowth(scope, now, eligible);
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

  // ---- a page: the trade and city with the most distinct paid jobs, then the most room
  if (pageDone) plan.skipped.push('page: already drafted this week');
  else if (places <= 0) plan.skipped.push('page: three drafts already wait for the founder');
  else {
    const rooms = read.room.filter(
      (room) =>
        room.freeDays > 0 &&
        areas.some((area) => norm(area.name) === norm(room.area)) &&
        coverage.coversTrade(room.trade) &&
        !pagesKnown.has(pageIdentity(room.trade, room.area, null)),
    );
    const pick = rooms
      .map((room) => ({ room, ...pageFigures(read, room) }))
      .sort(
        (a, b) =>
          b.distinct - a.distinct ||
          b.room.freeDays - a.room.freeDays ||
          a.room.trade.localeCompare(b.room.trade) ||
          a.room.area.localeCompare(b.room.area),
      )[0];
    if (!pick)
      plan.skipped.push('page: no trade has room in an area the business covers that is not already drafted');
    else {
      places -= 1;
      plan.page = {
        room: pick.room,
        figures: pick.figures,
        brief: {
          trade: pick.room.trade,
          city: pick.room.area,
          places: areas.find((area) => norm(area.name) === norm(pick.room.area))?.places.slice(0, 20) ?? [],
          figures: pick.figures,
          turnedDown,
        },
      };
    }
  }

  // ---- an offer: none live or upcoming over the window, none waiting, none turned down lately, room on its dates
  const start = addDays(ukDay(now), OFFER_LEAD_DAYS);
  const end = addDays(start, OFFER_LENGTH_DAYS - 1);
  const offerLines = [...(read.liveOffer ? [read.liveOffer] : []), ...read.upcomingOffers];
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
    const { freeDays, coverage: roomy } = offerRoom(eligible, start, end);
    if (freeDays === 0) plan.skipped.push('offer: no handyman has room on the offer’s dates');
    else {
      const earlier = read.paidByOffer;
      const figures: GrowthFigure[] = [
        ...(earlier.length && earlier[0]!.paid > 0
          ? [
              {
                source: 'paid_jobs_by_offer' as const,
                label: bounded(`Paid jobs from ${earlier[0]!.name}, last ${GROWTH_PAID_WEEKS} weeks`),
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
        coverage: roomy,
        figures,
        brief: {
          startDay: start,
          endDay: end,
          figures,
          turnedDown,
          earlierNames: [
            ...new Set([
              ...offerLines.map((offer) => offer.name),
              ...known
                .filter((row) => row.kind === 'offer' && taken(row))
                .map((row) => offerFields(row).name),
            ]),
          ],
        },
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
 * receipt per business and week, so a replay drafts nothing twice.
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
  },
): Promise<GrowthWeekReport> {
  const { now, runOn, drafter } = input;
  const plan = await withBusiness(db, business, (scope) => planGrowthWeek(scope, now, runOn));
  if (!plan) return { status: 'off', drafted: [], skipped: [] };
  const pageWords = plan.page ? await drafter.draftPage(plan.page.brief) : null;
  const offerWords = plan.offer ? await drafter.draftOffer(plan.offer.brief) : null;

  return withBusiness(db, business, async (scope) => {
    // The growth lock fences the switch and the other growth writes; the capacity locks fence every booking,
    // block and change to a diary, so the room read below is the room standing when these drafts commit.
    // Nothing is held while the model words them.
    await lockGrowth(scope);
    await input.assertCurrent?.(scope);
    await lockCapacity(scope, now);
    const report: GrowthWeekReport = { status: 'ran', drafted: [], skipped: [...plan.skipped] };
    const fresh = await planGrowthWeek(scope, now, runOn);
    if (!fresh) return { status: 'off', drafted: [], skipped: [] };

    if (plan.page) {
      const chosen = plan.page;
      const still =
        fresh.page &&
        pageIdentity(fresh.page.room.trade, fresh.page.room.area, null) ===
          pageIdentity(chosen.room.trade, chosen.room.area, null);
      if (!pageWords) report.skipped.push('page: the drafter wrote nothing');
      else if (!still) report.skipped.push('page: no longer eligible when the words came back');
      else if (
        pageWords.pageKind !== 'trade_city' ||
        pageWords.suburb !== null ||
        pageIdentity(pageWords.trade, pageWords.city, null) !==
          pageIdentity(chosen.room.trade, chosen.room.area, null)
      )
        report.skipped.push('page: the drafter wrote a page for a trade or place it was not given');
      else
        await save(
          scope,
          report,
          'page',
          { kind: 'page', fields: pageWords },
          fresh.page!.figures,
          now,
          runOn,
        );
    }

    if (plan.offer) {
      const chosen = plan.offer;
      const still = fresh.offer && fresh.offer.start === chosen.start && fresh.offer.end === chosen.end;
      const repeat = (name: string) =>
        chosen.brief.earlierNames.some((earlierName) => norm(earlierName) === norm(name));
      if (!offerWords) report.skipped.push('offer: the drafter wrote nothing');
      else if (!still) report.skipped.push('offer: no longer eligible when the words came back');
      else if (repeat(offerWords.name)) report.skipped.push('offer: the drafter repeated an earlier offer');
      else
        // Dates and snow are code's: the drafter words the offer, it does not choose when it runs.
        await save(
          scope,
          report,
          'offer',
          {
            kind: 'offer',
            fields: { ...offerWords, startDay: chosen.start, endDay: chosen.end, snow: false },
          },
          fresh.offer!.figures,
          now,
          runOn,
          fresh.offer!.coverage,
        );
    }
    return report;
  });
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
