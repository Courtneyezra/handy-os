/**
 * What a quote is priced and dated for before anyone holds the job: who it would go to, how far they
 * travel, and the days each date tier suggests. One reading for the quote agent's drafts (the
 * worker) and for a quote made by hand on the desk (the API).
 */
import { isUuid } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import type { FlexTierRule } from '@handy-os/domain';
import { loadFlexConfig, priorityReachEnds, type FlexDays, type ManualQuoteVisit } from '@handy-os/quoting';
import {
  addDays,
  capacityOverDays,
  diaryMinutes,
  distanceMiles,
  partnerFits,
  ukDay,
} from '@handy-os/scheduling';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { packedOrder, packerSettings, type PackedContext } from './allocation';
import { firstToPrice, type BestFit } from './day';
import { eligibleHandymen, MAX_ROUTED_HANDYMEN, placesFor } from './places';
import { leadSlotFor, secondVisitFor, teamPlansFor, twoVisitPlansFor, windowFor } from './team-days';
import { suggestSlots } from './suggest-slots';
import type { TravelTimeProvider } from './travel';
import type { VroomSolver } from './vroom';

const { assignments, contractorProfiles, jobs, properties, quotes, quoteVersions } = schema;

export interface QuoteDayDeps {
  /** The routing sidecar; null or absent estimates the drive. */
  vroom?: VroomSolver | null;
  travel?: TravelTimeProvider;
}

interface Place {
  postcode: string | null;
  latitude: number | null;
  longitude: number | null;
}

/** From the handyman's base to the property in a straight line; null when either is unknown. */
export async function travelMilesOf(
  scope: BusinessScope,
  handyman: string | null,
  property: { latitude: number | null; longitude: number | null },
): Promise<number | null> {
  if (!handyman || !isUuid(handyman) || property.latitude === null || property.longitude === null)
    return null;
  const [profile] = await scope.tx
    .select({
      latitude: contractorProfiles.baseLatitude,
      longitude: contractorProfiles.baseLongitude,
    })
    .from(contractorProfiles)
    .where(
      and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.partyId, handyman)),
    );
  if (profile?.latitude == null || profile.longitude == null) return null;
  return distanceMiles(
    { latitude: profile.latitude, longitude: profile.longitude },
    { latitude: property.latitude, longitude: property.longitude },
  );
}

/** How far ahead the quote page reads his diary for its dates (`QUOTE_DATES_AHEAD`, apps/api/src/quote-page.ts). */
const QUOTE_DATES_AHEAD = 28;

/**
 * Where a tier's suggested days may fall: its reach from tomorrow, less the days the quote page keeps
 * for Priority (`priorityReachEnds`, the page's own rule), so every day stored is one the page shows.
 * Priority keeps its whole reach. Null when nothing of the tier's reach
 * is left.
 */
export async function suggestionReach(
  scope: BusinessScope,
  rules: readonly FlexTierRule[],
  rule: FlexTierRule,
  handymanPartyId: string,
  now: Date,
): Promise<{ startOffsetDays: number; windowDays: number } | null> {
  const whole = { startOffsetDays: 1, windowDays: rule.horizonDays };
  if (rule.premium) return whole;
  const firstDay = addDays(ukDay(now), 1);
  const diary = await capacityOverDays(
    scope,
    { contractorPartyId: handymanPartyId, from: firstDay, days: QUOTE_DATES_AHEAD },
    now,
  );
  // A day with working hours, booked up or not, as the page reads it.
  const nextWorkingDay = diary.find((day) => day.window !== undefined)?.day ?? null;
  const reachEnds = priorityReachEnds(rules, firstDay, nextWorkingDay);
  if (reachEnds === null) return whole;
  let startOffsetDays = 1;
  while (addDays(firstDay, startOffsetDays - 1) <= reachEnds) startOffsetDays++;
  const windowDays = rule.horizonDays - (startOffsetDays - 1);
  return windowDays > 0 ? { startOffsetDays, windowDays } : null;
}

/** The days one date tier suggests from a handyman's diary, for a visit of `minutes` at a place. */
export async function suggestTierDays(
  scope: BusinessScope,
  input: {
    jobId: string;
    handyman: string;
    place: Place;
    tier: string;
    minutes: number;
    slotLimit?: number;
  },
  now: Date,
  deps: QuoteDayDeps,
) {
  const rules = (await loadFlexConfig(scope)).tiers;
  const rule = rules.find((r) => r.tier === input.tier);
  if (!rule) return [];
  const reach = await suggestionReach(scope, rules, rule, input.handyman, now);
  if (!reach) return [];
  const slots = await suggestSlots(
    scope,
    {
      handymanPartyId: input.handyman,
      place: input.place,
      tier: rule.tier,
      ...reach,
      jobMinutes: input.minutes,
      excludeJobId: input.jobId,
      // Pick a Day offers every day of its reach, each priced by its route band.
      limit: rule.tier === 'pick_a_day' ? Number.POSITIVE_INFINITY : input.slotLimit,
    },
    now,
    { vroom: deps.vroom ?? null, ...(deps.travel ? { provider: deps.travel } : {}) },
  );
  return slots.days.map((d) => ({
    date: d.date,
    slot: d.slot,
    routeReason: d.routeReason,
    source: slots.source,
    addedDriveMinutes: d.addedDriveMinutes,
    jobsThatDay: d.jobsThatDay,
  }));
}

/**
 * The days a date tier suggests for a job that needs a team: the lead's own empty days, in the tier's
 * reach, on which the partner's part also fits (or, for two visits, the partner has a free half in the
 * week after), each named to the lead so checkout books them. Null while team days and two visits are off, when a single handyman can do the job, or when no pair has a day, and then
 * the caller suggests its days as before.
 */
export async function suggestTeamTierDays(
  scope: BusinessScope,
  input: Parameters<typeof suggestTierDays>[1],
  now: Date,
  deps: QuoteDayDeps,
) {
  const teams = (await teamPlansFor(scope, input.jobId, now)) ?? [];
  // Two visits are sold on Pick a Day alone.
  const visits =
    input.tier === 'pick_a_day'
      ? ((await twoVisitPlansFor(scope, input.jobId, now, input.minutes)) ?? [])
      : [];
  if (!teams.length && !visits.length) return null;
  type Day = Awaited<ReturnType<typeof suggestTierDays>>[number] & { handyman?: string };
  const out = new Map<string, Day>();
  const window = visits.length ? await windowFor(scope, input.jobId, now) : null;
  // Team days first: two visits fill only the days no team day takes.
  for (const [twoVisits, plans] of [
    [false, teams],
    [true, visits],
  ] as const)
    for (const plan of plans) {
      const leadDays = await suggestTierDays(
        scope,
        { ...input, handyman: plan.leadPartyId, minutes: plan.leadDiaryMinutes },
        now,
        deps,
      );
      for (const day of leadDays) {
        if (out.has(`${day.date}/${day.slot ?? ''}`) || day.jobsThatDay !== 0) continue;
        const leadSlot = (day.slot as 'am' | 'pm' | 'full_day' | undefined) ?? 'full_day';
        const fits = twoVisits
          ? !!(await secondVisitFor(
              scope,
              input.jobId,
              plan,
              { day: day.date, slot: leadSlotFor(leadSlot, plan.leadDiaryMinutes), sold: leadSlot },
              now,
              window!,
            ))
          : await partnerFits(
              scope,
              {
                partnerPartyId: plan.partnerPartyId,
                day: day.date,
                leadSlot,
                minutes: plan.partnerDiaryMinutes,
              },
              now,
            );
        if (fits) out.set(`${day.date}/${day.slot ?? ''}`, { ...day, handyman: plan.leadPartyId });
      }
    }
  return out.size ? [...out.values()].sort((a, b) => a.date.localeCompare(b.date)) : null;
}

/**
 * The days a date tier suggests while the day packer is on: every eligible handyman's route is read,
 * and each date is priced from the handyman the packer would book that day, named on the day
 * (`handyman`) so the version records whom it was priced for and checkout prefers him. Off, or with no
 * handyman eligible, it is the one handyman's days as before (`suggestTierDays`).
 */
export async function suggestPackedTierDays(
  scope: BusinessScope,
  input: Parameters<typeof suggestTierDays>[1],
  now: Date,
  deps: QuoteDayDeps,
) {
  // Where no single handyman can do the job in the customer's time frame, two share a day (off by default).
  const team = await suggestTeamTierDays(scope, input, now, deps);
  if (team) return team;
  const packer = await packerSettings(scope);
  // At most ten handymen are routed per quote, nearest first, each once.
  const eligible = packer ? await eligibleHandymen(scope, input.jobId, now) : [];
  const handymen = [...eligible]
    .sort(
      (a, b) =>
        (a.miles ?? Number.POSITIVE_INFINITY) - (b.miles ?? Number.POSITIVE_INFINITY) ||
        a.partyId.localeCompare(b.partyId),
    )
    .slice(0, MAX_ROUTED_HANDYMEN);
  if (!packer || !handymen.length) return suggestTierDays(scope, input, now, deps);
  // Every handyman's own days, then for each date the placer's order that books it (pay toward the
  // aim, route band, home history, penalties) picks among those who offered it.
  type Day = Awaited<ReturnType<typeof suggestTierDays>>[number];
  const offered = new Map<string, { day: Day; by: Map<string, Day> }>();
  for (const { partyId } of handymen)
    for (const day of await suggestTierDays(scope, { ...input, handyman: partyId }, now, deps)) {
      const key = `${day.date}/${day.slot ?? ''}`;
      const entry = offered.get(key) ?? { day, by: new Map<string, Day>() };
      entry.by.set(partyId, day);
      offered.set(key, entry);
    }
  const out: Day[] = [];
  if (!offered.size) return out;
  // The placer reads each offered part of the day once (a morning, an afternoon, a whole day), over the
  // dates offered in it, with the quote's own minutes and the booking check, so a date is priced only
  // from a place that exact slot passes. One ranking context serves every date.
  const context: PackedContext = {};
  const parts = new Map<string, Array<{ day: Day; by: Map<string, Day> }>>();
  for (const entry of offered.values()) {
    const key = entry.day.slot ?? '';
    parts.set(key, [...(parts.get(key) ?? []), entry]);
  }
  for (const [part, entries] of parts) {
    const dates = entries.map((entry) => entry.day.date).sort();
    const slot = part === 'am' || part === 'pm' || part === 'full_day' ? part : undefined;
    const placed = (await placesFor(scope, input.jobId, {
      now,
      handymen,
      packer,
      context,
      skipDates: true,
      window: {
        from: dates[0],
        through: dates[dates.length - 1],
        minutes: input.minutes,
        accept: slot ?? true,
        ...(slot === 'am' || slot === 'pm' ? { slot } : {}),
      },
    }))!;
    for (const entry of entries) {
      // Only a handyman with a place on this very date that passed the fit can be the one it is priced for.
      const placedOn = new Map<string, BestFit>();
      for (const h of handymen.filter((h) => entry.by.has(h.partyId))) {
        const fit = placed.fits.get(h.partyId);
        const place = fit?.places.find((p) => p.day === entry.day.date);
        if (fit && place)
          placedOn.set(h.partyId, {
            ...fit,
            aimGapPence: place.aimGapPence,
            addedDriveMinutes: place.addedDriveMinutes,
            bandRank: place.bandRank,
            firstDay: place.day,
            places: [place],
          });
      }
      const candidates = handymen.filter((h) => placedOn.has(h.partyId));
      if (!candidates.length) continue;
      const ordered = await packedOrder(scope, input.jobId, candidates, placedOn, null, now, packer, context);
      const pick = ordered?.[0]?.partyId ?? candidates[0]!.partyId;
      const place = placedOn.get(pick)!.places[0]!;
      out.push({
        ...entry.by.get(pick)!,
        addedDriveMinutes: place.addedDriveMinutes,
        handyman: pick,
      } as Day);
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * The visit a hand-made quote is worked out for: the job's handyman, else the one its standing quote
 * was priced for, else the first the matcher would offer it to. A check reads the same days a send
 * does: Pick a Day's route bands come from them, and the profit floor judges each band.
 */
export async function manualQuoteVisit(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; minutes: number },
  deps: QuoteDayDeps,
  now: Date,
): Promise<ManualQuoteVisit> {
  return withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({
        postcode: properties.postcode,
        latitude: properties.latitude,
        longitude: properties.longitude,
      })
      .from(jobs)
      .leftJoin(
        properties,
        and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)),
      )
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
    if (!job) return { pricedForPartyId: null, flexDays: {} };
    const [lead] = await scope.tx
      .select({ partyId: assignments.contractorPartyId })
      .from(assignments)
      .where(
        and(
          eq(assignments.businessId, scope.businessId),
          eq(assignments.jobId, input.jobId),
          eq(assignments.role, 'lead'),
          isNull(assignments.releasedAt),
        ),
      );
    const [priced] = lead
      ? []
      : await scope.tx
          .select({ pricedFor: quoteVersions.pricedFor })
          .from(quoteVersions)
          .innerJoin(
            quotes,
            and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
          )
          .where(
            and(
              eq(quoteVersions.businessId, scope.businessId),
              eq(quotes.jobId, input.jobId),
              inArray(quoteVersions.status, ['draft', 'approved', 'held']),
            ),
          );
    const handyman =
      lead?.partyId ??
      priced?.pricedFor?.replace(/^party:/, '') ??
      (await firstToPrice(scope, input.jobId, now)) ??
      null;
    const travelDistanceMiles = await travelMilesOf(scope, handyman, job);
    const flexDays: FlexDays = {};
    if (handyman) {
      const minutes = await diaryMinutes(scope, input.minutes, []);
      // Priority's days are the diary's when the customer looks, not the route's.
      for (const rule of (await loadFlexConfig(scope)).tiers)
        if (!rule.premium)
          flexDays[rule.tier] = await (lead ? suggestTierDays : suggestPackedTierDays)(
            scope,
            { jobId: input.jobId, handyman, place: job, tier: rule.tier, minutes },
            now,
            deps,
          );
    }
    return { pricedForPartyId: handyman, pricingContext: { travelDistanceMiles }, flexDays };
  });
}
