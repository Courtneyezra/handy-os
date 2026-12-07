/**
 * The founder's bookings screen: which quote links were opened in the last `BOOKINGS_WINDOW_DAYS`
 * days, and which of those jobs were paid for, by what the desk read of the customer (property,
 * urgency, price focus), the postcode district, the channel the customer wrote on, the way they
 * booked, and the variant of each page test their link was shown.
 *
 * Read from the event record's page interactions (`quote_opened`, `book_tapped`, `way_chosen`), the
 * paid checkouts (`checkout.paid`, which every payment writes, a handyman's price or Handy's instant
 * price alike) and the case file's picture. The picture is read for a closed word only: a fact counts
 * when the desk holds it as supported or confirmed and not negated, otherwise the customer is in
 * `unknown` (`none` for price focus). A page test counts only the links first opened while it ran,
 * from the history of the setting that switches it. Nothing
 * here writes, and nothing leaves the database: the customer's words are never read.
 */
import {
  BOOKINGS_WINDOW_DAYS,
  BOOKING_DIMENSIONS,
  QUOTE_PAGE_EXPERIMENT_NAMES,
  QUOTE_WAYS,
  type FounderBookings,
  type QuotePageExperiment,
  type QuoteWay,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { loadQuotePageConfig } from '@handy-os/quoting';
import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { firstQuoteSends } from './founder';
import { districtOf } from './home';

const { caseFiles, events, jobs, properties, quoteVersions, quotes, settingVersions, turns } = schema;

const UNKNOWN = 'unknown';
const DAY_MS = 86_400_000;

/** The 95% Wilson range of a booked share. Null with nothing opened. */
export function bookedShare(opened: number, booked: number) {
  if (opened === 0) return { opened, booked, rate: null, low: null, high: null };
  const z = 1.96;
  const p = booked / opened;
  const denominator = 1 + (z * z) / opened;
  const centre = (p + (z * z) / (2 * opened)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / opened + (z * z) / (4 * opened * opened))) / denominator;
  return { opened, booked, rate: p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

interface Fact {
  dimension?: unknown;
  value?: unknown;
  status?: unknown;
  polarity?: unknown;
  observedAt?: unknown;
}

/** The newest fact the desk holds of a dimension, as its closed word; `unknown` when it holds none. */
function pictureWord(record: unknown, dimension: string, otherwise = UNKNOWN): string {
  const facts = ((record as { context?: { picture?: { facts?: Fact[] } } } | null)?.context?.picture?.facts ??
    []) as Fact[];
  const held = facts
    .filter(
      (fact) =>
        fact.dimension === dimension &&
        typeof fact.value === 'string' &&
        (fact.status === 'supported' || fact.status === 'confirmed') &&
        fact.polarity !== 'negated',
    )
    .sort((a, b) => String(a.observedAt).localeCompare(String(b.observedAt)));
  const word = held.at(-1)?.value;
  return typeof word === 'string' ? word : otherwise;
}

type Tally = Map<string, { opened: number; booked: number }>;

function count(tally: Tally, group: string, booked: boolean) {
  const row = tally.get(group) ?? { opened: 0, booked: 0 };
  row.opened += 1;
  if (booked) row.booked += 1;
  tally.set(group, row);
}

const shares = (tally: Tally) =>
  [...tally]
    .map(([group, row]) => ({ group, ...bookedShare(row.opened, row.booked) }))
    .sort((a, b) => b.opened - a.opened || a.group.localeCompare(b.group));

/**
 * Whether a page test was running at an instant, from the history of `quoting.quote_page`: the
 * newest version at or before it decides, and none before it means the default, off.
 */
async function testsRunning(scope: BusinessScope) {
  const versions = await scope.tx
    .select({ value: settingVersions.value, at: settingVersions.changedAt })
    .from(settingVersions)
    .where(
      and(eq(settingVersions.businessId, scope.businessId), eq(settingVersions.key, 'quoting.quote_page')),
    )
    .orderBy(settingVersions.changedAt);
  return (test: QuotePageExperiment, at: Date): boolean => {
    const stood = versions.filter((v) => v.at <= at).at(-1);
    const experiments = (stood?.value as { experiments?: Record<string, unknown> } | undefined)?.experiments;
    return experiments?.[test] === true;
  };
}

export async function founderBookings(scope: BusinessScope, now: Date): Promise<FounderBookings> {
  const start = new Date(now.getTime() - BOOKINGS_WINDOW_DAYS * DAY_MS);
  const name = sql<string>`${events.payload} ->> 'name'`;
  const variation = sql<Record<string, string> | null>`${events.payload} -> 'variation'`;
  const way = sql<string | null>`${events.payload} ->> 'way'`;

  const opens = await scope.tx
    .select({ jobId: quotes.jobId, variation, at: events.occurredAt })
    .from(events)
    .innerJoin(
      quoteVersions,
      and(eq(quoteVersions.businessId, events.businessId), eq(quoteVersions.id, events.subjectId)),
    )
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote_page.interaction'),
        eq(name, 'quote_opened'),
        gte(events.occurredAt, start),
        lt(events.occurredAt, now),
      ),
    )
    .orderBy(events.occurredAt);
  // The variation a job's link was first opened under: a link keeps its variant, so a later open agrees.
  const firstOpen = new Map<string, { variation: Record<string, string> | null; at: Date }>();
  for (const row of opens)
    if (!firstOpen.has(row.jobId)) firstOpen.set(row.jobId, { variation: row.variation, at: row.at });
  const jobIds = [...firstOpen.keys()];

  const tapped = new Set<string>();
  const paidJobs = new Set<string>();
  const paidCheckouts = new Set<string>();
  const chosen = new Map<string, QuoteWay>();
  if (jobIds.length) {
    const checkoutId = sql<string | null>`${events.payload} ->> 'checkoutId'`;
    const later = await scope.tx
      .select({ jobId: quotes.jobId, name, way, checkoutId })
      .from(events)
      .innerJoin(
        quoteVersions,
        and(eq(quoteVersions.businessId, events.businessId), eq(quoteVersions.id, events.subjectId)),
      )
      .innerJoin(
        quotes,
        and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
      )
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.type, 'quote_page.interaction'),
          inArray(name, ['book_tapped', 'way_chosen']),
          inArray(quotes.jobId, jobIds),
        ),
      );
    for (const row of later) {
      if (row.name === 'book_tapped') tapped.add(row.jobId);
      else if (row.checkoutId && (QUOTE_WAYS as readonly string[]).includes(row.way ?? ''))
        chosen.set(row.checkoutId, row.way as QuoteWay);
    }
    const paid = await scope.tx
      .select({ jobId: events.jobId, checkoutId: events.subjectId })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.type, 'checkout.paid'),
          inArray(events.jobId, jobIds),
        ),
      );
    for (const row of paid) {
      if (row.jobId) paidJobs.add(row.jobId);
      paidCheckouts.add(row.checkoutId);
    }
  }

  const pictures = new Map<string, unknown>();
  const districts = new Map<string, string | null>();
  const channels = new Map<string, string>();
  if (jobIds.length) {
    for (const row of await scope.tx
      .select({ jobId: caseFiles.jobId, record: caseFiles.record })
      .from(caseFiles)
      .where(and(eq(caseFiles.businessId, scope.businessId), inArray(caseFiles.jobId, jobIds)))
      .orderBy(caseFiles.openedAt)) {
      if (row.jobId) pictures.set(row.jobId, row.record);
    }
    for (const row of await scope.tx
      .select({ jobId: jobs.id, postcode: properties.postcode })
      .from(jobs)
      .leftJoin(
        properties,
        and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)),
      )
      .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, jobIds)))) {
      districts.set(row.jobId, districtOf(row.postcode));
    }
    for (const row of await scope.tx
      .select({ jobId: turns.jobId, channel: turns.channel })
      .from(turns)
      .where(
        and(
          eq(turns.businessId, scope.businessId),
          inArray(turns.jobId, jobIds),
          eq(turns.direction, 'inbound'),
        ),
      )
      .orderBy(turns.occurredAt)) {
      if (row.jobId && !channels.has(row.jobId)) channels.set(row.jobId, row.channel);
    }
  }

  const tallies = Object.fromEntries(BOOKING_DIMENSIONS.map((d) => [d, new Map()])) as Record<
    (typeof BOOKING_DIMENSIONS)[number],
    Tally
  >;
  const byTest = Object.fromEntries(QUOTE_PAGE_EXPERIMENT_NAMES.map((t) => [t, new Map()])) as Record<
    (typeof QUOTE_PAGE_EXPERIMENT_NAMES)[number],
    Tally
  >;
  const ways = new Map<QuoteWay, { opened: number; booked: number }>();
  const ran = await testsRunning(scope);
  for (const jobId of jobIds) {
    const paid = paidJobs.has(jobId);
    const record = pictures.get(jobId);
    count(tallies.property, pictureWord(record, 'property'), paid);
    count(tallies.urgency, pictureWord(record, 'urgency'), paid);
    count(tallies.priceFocus, pictureWord(record, 'priceSensitivity', 'none'), paid);
    count(tallies.area, districts.get(jobId) ?? UNKNOWN, paid);
    count(tallies.channel, channels.get(jobId) ?? UNKNOWN, paid);
    const seen = firstOpen.get(jobId);
    for (const test of QUOTE_PAGE_EXPERIMENT_NAMES) {
      const variant = seen?.variation?.[test];
      if (variant && ran(test, seen!.at)) count(byTest[test], variant, paid);
    }
  }
  for (const [checkoutId, chosenWay] of chosen) {
    const row = ways.get(chosenWay) ?? { opened: 0, booked: 0 };
    row.opened += 1;
    if (paidCheckouts.has(checkoutId)) row.booked += 1;
    ways.set(chosenWay, row);
  }

  const sent = [...(await firstQuoteSends(scope, now))].filter(([, at]) => at >= start).length;
  const config = await loadQuotePageConfig(scope);
  return {
    from: start.toISOString().slice(0, 10),
    to: now.toISOString().slice(0, 10),
    funnel: {
      sent,
      opened: jobIds.length,
      bookTapped: tapped.size,
      booked: jobIds.filter((id) => paidJobs.has(id)).length,
    },
    dimensions: BOOKING_DIMENSIONS.map((dimension) => ({ dimension, groups: shares(tallies[dimension]) })),
    ways: QUOTE_WAYS.map((w) => ({
      way: w,
      ...bookedShare(ways.get(w)?.opened ?? 0, ways.get(w)?.booked ?? 0),
    })),
    tests: QUOTE_PAGE_EXPERIMENT_NAMES.map((test) => ({
      test,
      running: config.experiments[test],
      variants: shares(byTest[test]).map(({ group, ...rest }) => ({ variant: group, ...rest })),
    })),
  };
}
