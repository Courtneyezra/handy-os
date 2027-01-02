/**
 * Team days (HAO-876, Part 3): a job is booked to two handymen on one day only when no single handyman
 * can do it in the customer's time frame. Off by default: `allocation.team_days` reads `off`, and then
 * nothing here answers.
 *
 * Only the work the customer buys is shared: the lines she keeps on the version she pays for, the option
 * she picked of an either-or pair (`soldLines`). The lead takes every such line they have a yes for and
 * the partner takes the rest, each line judged by the rule a single handyman is (`teamSplits`, pure, in
 * @handy-os/domain; `teamCandidates`). A line is never split. The partner's part is their own lines' time
 * on site; the lead's is the rest of what she bought, with the materials trip, her gift and the service
 * options, since the lead holds the job's one booking. Each part is one day or less, on the same day.
 *
 * A team day is sold only as Pick a Day: a day after today she named, in the daytime. Priority, today, Let
 * us pick, Flex and the night stay on the single handyman's paths. It is offered and held by one rule
 * (`teamDayOpen`), inside the customer's window and, on a tenant's repair, on the tenant's days, and only
 * where the single handymen's own days (`picksDiary`) have none in that window.
 *
 * The customer pays what an empty day costs, not what the partner's route would save: a team day is
 * offered only on a day the lead has no other job, so its route band is the empty day's whatever the
 * partner's day holds. Nothing here changes that band or any price.
 *
 * Not built yet, and why it stays off: the partner's pay, their own visit notice, hand-back and repost
 * per part. Until they are, the lead's agreed pay covers the whole job.
 */
import { type DiarySlot } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { customerWindow, teamSplits, type CustomerWindow, type TeamSplit } from '@handy-os/domain';
import {
  bookedStart,
  keptToTenantDays,
  leadDayEmpty,
  loadJobBooking,
  partFits,
  partnerSlot,
  quoteDiary,
  SLOT_CAPACITY_MIN,
  teamCandidates,
  TEAM_PART_MINUTES_MAX,
  ukDay,
  type SlotType,
  type SoldWork,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { barredUntil, picksDiary, SLOT_ORDER } from './picks-diary';
import { readTeamDays } from './settings';

/** The most splits weighed for one job: the lead does most of the work, so the first few are the ones. */
const SPLITS_WEIGHED = 5;

/** What a customer buys, as a team day reads it: the work, and the diary minutes she books for all of it. */
export interface TeamSale {
  sold: SoldWork;
  minutes: number;
}

export interface TeamSplitPlan extends TeamSplit {
  /** The lead's diary minutes: everything she bought but the partner's lines. */
  leadMinutes: number;
}

/** Whether a sale is Pick a Day: a day she named at its own price, the only way a team day is sold. */
export const pickADay = (tier: string | null | undefined): boolean => tier == null || tier === 'pick_a_day';

/**
 * The ways two handymen could share the work sold, best first, while team days are on and no single
 * handyman can do it in the customer's time frame. Null otherwise, and whenever no pair has a yes for
 * every line sold with each part inside one day.
 */
export async function teamPlansFor(
  scope: BusinessScope,
  jobId: string,
  sale: TeamSale,
  now: Date,
): Promise<TeamSplitPlan[] | null> {
  if ((await readTeamDays(scope)) === 'off') return null;
  const { lines, candidates } = await teamCandidates(scope, jobId, sale.sold, now);
  if (!lines.length) return null;
  const splits = teamSplits(
    lines.map((line) => ({ id: line.id, minutes: line.minutes + line.allowanceMinutes })),
    candidates,
    TEAM_PART_MINUTES_MAX,
  );
  if (!splits.length) return null;
  if (await singleCanDo(scope, jobId, sale.minutes, now)) return null;
  const plans: TeamSplitPlan[] = [];
  for (const split of splits.slice(0, SPLITS_WEIGHED)) {
    const leadMinutes = Math.max(sale.minutes - split.partnerMinutes, 1);
    if (leadMinutes <= TEAM_PART_MINUTES_MAX) plans.push({ ...split, leadMinutes });
  }
  return plans.length ? plans : null;
}

/**
 * Whether a single handyman can be booked for the whole sale inside the customer's window: a day the
 * single handymen's own calendar offers (`picksDiary`: their bars and a tenant's days applied), the
 * rule that keeps a team day to the jobs that need one.
 */
async function singleCanDo(
  scope: BusinessScope,
  jobId: string,
  minutes: number,
  now: Date,
): Promise<boolean> {
  const window = await windowOf(scope, jobId, now);
  const { dates } = await picksDiary(scope, jobId, minutes, now);
  return dates.some((date) => inWindow(window, date.day));
}

/** The customer's window, as her page keeps its dates to it: on a tenant's repair the days they gave are the window. */
async function windowOf(scope: BusinessScope, jobId: string, now: Date): Promise<CustomerWindow> {
  const [job] = await scope.tx
    .select({ timeframe: schema.jobs.customerTimeframe, tenantPartyId: schema.jobs.tenantPartyId })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  return customerWindow(job?.tenantPartyId ? null : (job?.timeframe ?? null), ukDay(now));
}

const inWindow = (window: CustomerWindow, day: string) => window.whole || day <= window.through;

/**
 * The parts of the day each handyman's part takes on a team day booked for `slot`, the part she chose:
 * a half day keeps both to it, and a whole day gives a part of a half day or less the morning.
 * Null for an evening, which a team day never is.
 */
export function teamSlots(
  slot: DiarySlot,
  plan: TeamSplitPlan,
): { lead: SlotType; partner: SlotType } | null {
  if (slot === 'evening') return null;
  const lead = slot !== 'full_day' ? slot : plan.leadMinutes > SLOT_CAPACITY_MIN.am ? 'full_day' : 'am';
  return { lead, partner: partnerSlot(lead, plan.partnerMinutes) };
}

/**
 * The one rule a team day is offered and held by: a day after today, in the daytime, inside the customer's
 * window and on a tenant's days; neither handyman barred from it; the lead with no other work that day; and
 * each part fitting that one day in its own diary. The parts of the day each takes, or null. The hold asks
 * it again under the diary locks, so a day offered is a day the hold can take.
 */
export async function teamDayOpen(
  scope: BusinessScope,
  input: { jobId: string; plan: TeamSplitPlan; day: string; slot: DiarySlot; ignoreBookingId?: string },
  now: Date,
): Promise<{ lead: SlotType; partner: SlotType } | null> {
  const { jobId, plan, day, ignoreBookingId } = input;
  const slots = teamSlots(input.slot, plan);
  if (!slots || day <= ukDay(now) || !inWindow(await windowOf(scope, jobId, now), day)) return null;
  const tenant = await keptToTenantDays(scope, jobId, {
    dates: [{ day, slots: [input.slot] }],
    nextWorkingDay: null,
  });
  if (!tenant.dates.length) return null;
  for (const [partyId, slot] of [
    [plan.leadPartyId, slots.lead],
    [plan.partnerPartyId, slots.partner],
  ] as const) {
    const bar = await barredUntil(scope, partyId, now);
    if (bar && bar > bookedStart(day, slot)) return null;
  }
  const ignored = ignoreBookingId ? { ignoreBookingId } : {};
  if (!(await leadDayEmpty(scope, { leadPartyId: plan.leadPartyId, day, ...ignored }, now))) return null;
  const lead = { partyId: plan.leadPartyId, day, slot: slots.lead, minutes: plan.leadMinutes, ...ignored };
  if (!(await partFits(scope, lead, now))) return null;
  const partner = {
    partyId: plan.partnerPartyId,
    day,
    slot: slots.partner,
    minutes: plan.partnerMinutes,
    ...ignored,
  };
  return (await partFits(scope, partner, now)) ? slots : null;
}

/**
 * The days Pick a Day may offer as a team day, in the parts of the day a single handyman's calendar would
 * list for the whole sale's minutes: each plan's lead's days, as `teamDayOpen` finds them.
 */
export async function teamDiaryDates(
  scope: BusinessScope,
  jobId: string,
  sale: TeamSale,
  now: Date,
): Promise<Array<{ day: string; slots: DiarySlot[] }>> {
  const plans = await teamPlansFor(scope, jobId, sale, now);
  if (!plans) return [];
  // The job's own held place is read past, as `picksDiary` reads it for a single handyman.
  const own = await loadJobBooking(scope, jobId);
  const ignored = own?.status === 'held' ? { ignoreBookingId: own.id } : {};
  const parts: DiarySlot[] = sale.minutes > SLOT_CAPACITY_MIN.am ? ['full_day'] : ['am', 'pm'];
  const out = new Map<string, DiarySlot[]>();
  for (const plan of plans) {
    const { dates } = await quoteDiary(
      scope,
      plan.leadPartyId,
      plan.leadMinutes,
      now,
      ignored.ignoreBookingId,
    );
    for (const { day } of dates)
      for (const slot of parts) {
        if (out.get(day)?.includes(slot)) continue;
        if (await teamDayOpen(scope, { jobId, plan, day, slot, ...ignored }, now))
          out.set(day, [...(out.get(day) ?? []), slot]);
      }
  }
  return [...out.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, slots]) => ({ day, slots: slots.sort((a, b) => SLOT_ORDER[a] - SLOT_ORDER[b]) }));
}

/** A calendar's days with a team day's added: what Pick a Day offers, and nothing else does. */
export function withTeamDates(
  dates: ReadonlyArray<{ day: string; slots: DiarySlot[] }>,
  team: ReadonlyArray<{ day: string; slots: DiarySlot[] }>,
): Array<{ day: string; slots: DiarySlot[] }> {
  if (!team.length) return [...dates];
  const byDay = new Map(dates.map((date) => [date.day, new Set(date.slots)]));
  for (const { day, slots } of team) byDay.set(day, new Set([...(byDay.get(day) ?? []), ...slots]));
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, slots]) => ({ day, slots: [...slots].sort((a, b) => SLOT_ORDER[a] - SLOT_ORDER[b]) }));
}

/**
 * The days a way of booking offers: Pick a Day (or a quote with no ways, which sells a named day) the
 * single handymen's and a team day's, every other way the single handymen's alone.
 */
export const datesForTier = (
  tier: string | null,
  dates: ReadonlyArray<{ day: string; slots: DiarySlot[] }>,
  team: ReadonlyArray<{ day: string; slots: DiarySlot[] }>,
): Array<{ day: string; slots: DiarySlot[] }> => (pickADay(tier) ? withTeamDates(dates, team) : [...dates]);
