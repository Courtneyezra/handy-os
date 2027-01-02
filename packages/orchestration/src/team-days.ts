/**
 * Team days (HAO-876, Part 3): a job is booked to two handymen on one day only when no single handyman
 * can do it in the customer's time frame. Off by default: `allocation.team_days` reads `off`, and then
 * nothing here answers.
 *
 * The lead takes every line they have a yes for, the partner takes the rest, and the partner's part is
 * one day at most, on the lead's first day (`teamSplits`, pure, in @handy-os/domain). A line is never
 * split, and only the lines the customer keeps are shared, each judged by the rule a single handyman is
 * (`teamCandidates`). The lead holds the job's one booking, for the lead's own lines' minutes; the
 * partner's part is a row the resolver counts in their diary, for the partner's own lines' minutes,
 * while that booking stands (`placeTeamPart`).
 *
 * The customer pays what an empty day costs, not what the partner's route would save: a team day is
 * offered only on a day the lead has no other job, so its route band is the empty day's whatever the
 * partner's day holds. Nothing here changes that band or any price.
 *
 * Two visits (`twoVisitPlansFor`, `allocation.two_visits`) are the fallback where no team day is open in the
 * customer's window: the same lead and partner, the partner on a day of their own (`twoVisitPlacement`).
 *
 * Not built yet, and why it stays off: the partner's pay, their own visit notice, hand-back and repost
 * per part. Until they are, the lead's agreed pay covers the whole job.
 */
import { customerWindow, teamSplits, type CustomerWindow, type TeamSplit } from '@handy-os/domain';
import { dryingHoursOf } from '@handy-os/contracts';
import { type BusinessScope } from '@handy-os/db';
import { onSiteMinutes } from '@handy-os/quoting';
import { type DiarySlot } from '@handy-os/contracts';
import {
  addDays,
  bookedStart,
  visitFinish,
  diaryMinutes,
  jobNeeds,
  keptToTenantDays,
  leadDayEmpty,
  loadJobBooking,
  partnerFits,
  PARTNER_MINUTES_MAX,
  partnerHalves,
  quoteDiary,
  SECOND_VISIT_WINDOW_DAYS,
  SLOT_CAPACITY_MIN,
  teamCandidates,
  type TeamCandidate,
  ukDay,
  type NeededLine,
} from '@handy-os/scheduling';
import { packerSettings } from './allocation';
import { packedPlaceOrder } from './day';
import { readTeamDays, readTwoVisits } from './settings';

/** The most splits weighed for one job: the lead does most of the work, so the first few are the ones. */
const SPLITS_WEIGHED = 5;

export interface TeamSplitPlan extends TeamSplit {
  /** The partner's diary minutes, with a materials trip where a line of theirs needs one. */
  partnerDiaryMinutes: number;
  /** The lead's diary minutes for the lines that are not the partner's. */
  leadDiaryMinutes: number;
  /** The hours the lead's lines must dry, from the visit's finish, before anything is built on them; 0 for none. */
  leadDryingHours: number;
  /** The same for the partner's lines. */
  partnerDryingHours: number;
}

/**
 * The ways two handymen could share this job's kept lines, best first, while team days are on and no
 * single handyman can do them in the customer's time frame. Null otherwise, and whenever no pair has a
 * yes for every line.
 */
export async function teamPlansFor(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<TeamSplitPlan[] | null> {
  if ((await readTeamDays(scope)) === 'off') return null;
  return sharedPlansFor(scope, jobId, now);
}

/**
 * The ways two handymen could share this job when no single one can do it in the customer's time frame,
 * whether on one day (team days) or on two (`twoVisitPlansFor`), with neither setting asked.
 */
async function sharedPlansFor(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<TeamSplitPlan[] | null> {
  const { lines, candidates } = await teamCandidates(scope, jobId, now);
  if (!lines.length) return null;
  const splits = teamSplits(
    lines.map((line) => ({ id: line.id, minutes: line.minutes + line.allowanceMinutes })),
    candidates,
    PARTNER_MINUTES_MAX,
  );
  if (!splits.length) return null;
  if (await singleCanDo(scope, jobId, lines, candidates, now)) return null;
  const byId = new Map(lines.map((line) => [line.id, line]));
  const plans: TeamSplitPlan[] = [];
  for (const split of splits.slice(0, SPLITS_WEIGHED)) {
    const own: NeededLine[] = split.partnerLineIds.map((id) => byId.get(id)!);
    const rest = lines.filter((line) => !split.partnerLineIds.includes(line.id));
    const partnerDiaryMinutes = await diaryMinutes(scope, onSiteMinutes(own), own);
    if (partnerDiaryMinutes > PARTNER_MINUTES_MAX) continue;
    const leadDiaryMinutes = await diaryMinutes(scope, onSiteMinutes(rest), rest);
    plans.push({
      ...split,
      partnerDiaryMinutes,
      leadDiaryMinutes: Math.max(leadDiaryMinutes, 1),
      leadDryingHours: dryingHoursOf(rest.flatMap((line) => line.subcategories)),
      partnerDryingHours: dryingHoursOf(own.flatMap((line) => line.subcategories)),
    });
  }
  return plans.length ? plans : null;
}

/**
 * Whether one handyman with a yes for every kept line has a day for all of them inside the customer's
 * time frame: the rule that keeps a team day to the jobs that need one.
 */
async function singleCanDo(
  scope: BusinessScope,
  jobId: string,
  lines: NeededLine[],
  candidates: TeamCandidate[],
  now: Date,
): Promise<boolean> {
  const window = customerWindow((await jobNeeds(scope, jobId)).customerTimeframe, ukDay(now));
  const minutes = Math.max(await diaryMinutes(scope, onSiteMinutes(lines), lines), 1);
  for (const handyman of candidates.filter((c) => c.coveredLineIds.length === lines.length)) {
    const { dates } = await quoteDiary(scope, handyman.partyId, minutes, now);
    if (dates.some((date) => window.whole || date.day <= window.through)) return true;
  }
  return false;
}

/** The part of the day the lead's own lines take, given the part the whole job was asked for. */
export function leadSlotFor(slot: DiarySlot, leadMinutes: number): DiarySlot {
  if (slot === 'evening') return slot;
  if (leadMinutes > SLOT_CAPACITY_MIN.am) return 'full_day';
  return slot === 'full_day' ? 'am' : slot;
}

/**
 * The days a customer may book as a team day, as the page lists its dates for the whole job's minutes:
 * each plan's lead's open days for the lead's own lines, on which the lead has no other work and the
 * partner's part fits. The same test `holdTeamDay` makes under the diary locks, so a date offered is a
 * date the hold can take.
 */
export async function teamDiaryDates(
  scope: BusinessScope,
  jobId: string,
  minutes: number,
  now: Date,
  evenings = false,
  /** Only dates whose lead's part of the day the lead still has open, as a hold needs. */
  holdable = false,
): Promise<Array<{ day: string; slots: DiarySlot[] }>> {
  const plans = await teamPlansFor(scope, jobId, now);
  if (!plans) return [];
  // The job's own held place is read past, as `picksDiary` reads it for a single handyman.
  const own = await loadJobBooking(scope, jobId);
  const ignored = own?.status === 'held' ? own.id : undefined;
  const out = new Map<string, { day: string; slots: DiarySlot[] }>();
  for (const plan of plans) {
    const { dates } = await quoteDiary(
      scope,
      plan.leadPartyId,
      plan.leadDiaryMinutes,
      now,
      undefined,
      evenings,
    );
    for (const { day, slots } of dates) {
      if (!(await leadDayEmpty(scope, { leadPartyId: plan.leadPartyId, day, ignoreBookingId: ignored }, now)))
        continue;
      for (const open of slots as DiarySlot[]) {
        if (open === 'evening') continue;
        const slot: DiarySlot = minutes > SLOT_CAPACITY_MIN.am ? 'full_day' : open;
        if (out.get(day)?.slots.includes(slot)) continue;
        if (holdable && !(slots as DiarySlot[]).includes(leadSlotFor(slot, plan.leadDiaryMinutes))) continue;
        const fits = await partnerFits(
          scope,
          {
            partnerPartyId: plan.partnerPartyId,
            day,
            leadSlot: leadSlotFor(slot, plan.leadDiaryMinutes),
            minutes: plan.partnerDiaryMinutes,
            ignoreBookingId: ignored,
          },
          now,
        );
        if (fits) out.set(day, { day, slots: [...(out.get(day)?.slots ?? []), slot] });
      }
    }
  }
  return [...out.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * Whether a team day is open to this customer anywhere in her window: one she may book (the days a tenant
 * gave, for a tenant's repair) and whose lead's part of the day is open. Two visits are the fallback for a
 * window with none, so one such day, on any part of the day, rules them out.
 */
async function teamDayInWindow(
  scope: BusinessScope,
  jobId: string,
  minutes: number,
  now: Date,
  window: CustomerWindow,
): Promise<boolean> {
  const kept = await keptToTenantDays(scope, jobId, {
    dates: await teamDiaryDates(scope, jobId, minutes, now, false, true),
    nextWorkingDay: null,
  });
  return kept.dates.some((date) => date.day <= window.through);
}

/**
 * The customer's window for a job, read once for a run of dates. A done-by date is a hard end: the
 * window's own two-day minimum does not move it, for it bounds both visits.
 */
export async function windowFor(scope: BusinessScope, jobId: string, now: Date): Promise<CustomerWindow> {
  const { customerTimeframe } = await jobNeeds(scope, jobId);
  const window = customerWindow(customerTimeframe, ukDay(now));
  const byDate = customerTimeframe?.urgency === 'by_date' ? customerTimeframe.byDate : undefined;
  return byDate && byDate < window.through ? { ...window, through: byDate, whole: false } : window;
}

/**
 * Whether two visits may be sold on this booking: Pick a Day, and the days a tenant gave, never Let us
 * pick, Priority or an emergency's any-day booking.
 */
export const twoVisitsSold = (sale: {
  tier?: string | null;
  priorityThrough?: string | null;
  flexThrough?: string | null;
  anyDay?: boolean;
}): boolean =>
  !sale.anyDay &&
  !sale.priorityThrough &&
  !sale.flexThrough &&
  (sale.tier === undefined || sale.tier === null || sale.tier === 'pick_a_day');

/**
 * The ways to book a job as two visits (`allocation.two_visits`): the same lead and partner split as a
 * team day, when no single handyman can do it and no team day is open to the customer anywhere in her
 * window. The lead's part is one day at most. Null while the switch is off. `minutes`: the whole job's.
 */
export async function twoVisitPlansFor(
  scope: BusinessScope,
  jobId: string,
  now: Date,
  minutes: number,
): Promise<TeamSplitPlan[] | null> {
  if ((await readTwoVisits(scope)) === 'off') return null;
  const plans = (await sharedPlansFor(scope, jobId, now))?.filter(
    (plan) => plan.leadDiaryMinutes <= SLOT_CAPACITY_MIN.full_day,
  );
  if (!plans?.length) return null;
  if (await teamDayInWindow(scope, jobId, minutes, now, await windowFor(scope, jobId, now))) return null;
  return plans;
}

/**
 * The part of the day the lead takes for the part of it the page sold, among the lead's open parts:
 * one rule for the picker, the quote and the hold. Null when the lead has none of them.
 */
export function leadHalfFor(
  sold: DiarySlot,
  leadMinutes: number,
  open: readonly DiarySlot[],
): DiarySlot | null {
  if (sold === 'evening') return null;
  if (leadMinutes > SLOT_CAPACITY_MIN.am) return open.includes('full_day') ? 'full_day' : null;
  if (sold !== 'full_day') return open.includes(sold) ? sold : null;
  return (['am', 'pm'] as const).find((half) => open.includes(half)) ?? null;
}

/**
 * The one placement of a job as two visits, for the picker, the quote and the hold alike: the part of the
 * day the lead takes for the part sold (`leadHalfFor`, among `at.open` or, when not given, the lead's open
 * parts of `at.day` as a hold reads them under the diary locks) and the partner's visit that goes with it
 * (`secondVisitFor`). Null when either is missing, so a day offered is a day that can be held and paid.
 */
export async function twoVisitPlacement(
  scope: BusinessScope,
  jobId: string,
  plan: TeamSplitPlan,
  at: { day: string; sold: DiarySlot; open?: readonly DiarySlot[] },
  now: Date,
  window: CustomerWindow,
  ignoreBookingId?: string,
): Promise<{ leadSlot: DiarySlot; visit: { day: string; slot: DiarySlot } } | null> {
  const open =
    at.open ??
    ((await quoteDiary(scope, plan.leadPartyId, plan.leadDiaryMinutes, now, ignoreBookingId)).dates.find(
      (date) => date.day === at.day,
    )?.slots as DiarySlot[] | undefined) ??
    [];
  const leadSlot = leadHalfFor(at.sold, plan.leadDiaryMinutes, open);
  if (!leadSlot) return null;
  const visit = await secondVisitFor(
    scope,
    jobId,
    plan,
    { day: at.day, slot: leadSlot, sold: at.sold },
    now,
    window,
    ignoreBookingId,
  );
  return visit && { leadSlot, visit };
}

const HOUR = 3_600_000;

/**
 * The partner's visit for a lead working `lead.slot` of `lead.day` (`lead.sold`: the part of the day the page
 * sold): among the halves the partner's diary can take within a week either side of the lead's day, on a
 * different day, inside the customer's window and the days a tenant gave, the one the day packer likes best
 * (fullest diary first while the packer is off). Work that must dry sets the order: the lead's lines
 * first when they need drying, else the partner's first when theirs do, and the later visit starts no
 * sooner than the drying hours after the earlier one's finish, each as the diary places it. With nothing
 * to dry, either may go first. Null when the lead's own day is outside the window or the tenant's days.
 */
async function secondVisitFor(
  scope: BusinessScope,
  jobId: string,
  plan: TeamSplitPlan,
  lead: { day: string; slot: DiarySlot; sold: DiarySlot },
  now: Date,
  window: CustomerWindow,
  ignoreBookingId?: string,
): Promise<{ day: string; slot: DiarySlot } | null> {
  const today = ukDay(now);
  if (lead.day > window.through || !(await tenantGave(scope, jobId, lead.day, lead.sold))) return null;
  const leadStart = bookedStart(lead.day, lead.slot).getTime();
  const leadFinish = visitFinish(lead.day, lead.slot, plan.leadDiaryMinutes).getTime();
  const partnerFirst = plan.partnerDryingHours > 0 && plan.leadDryingHours === 0;
  const halves = await partnerHalves(
    scope,
    {
      partnerPartyId: plan.partnerPartyId,
      from: [addDays(lead.day, -SECOND_VISIT_WINDOW_DAYS), addDays(today, 1)].sort().at(-1)!,
      through: addDays(lead.day, SECOND_VISIT_WINDOW_DAYS),
      minutes: plan.partnerDiaryMinutes,
      ...(ignoreBookingId ? { ignoreBookingId } : {}),
    },
    now,
  );
  const fits = halves
    .filter((half) => half.day !== lead.day && half.day > today && half.day <= window.through)
    .filter((half) => {
      const slot = half.slot as DiarySlot;
      const start = bookedStart(half.day, slot).getTime();
      const finish = visitFinish(half.day, slot, plan.partnerDiaryMinutes).getTime();
      return partnerFirst
        ? leadStart >= finish + plan.partnerDryingHours * HOUR
        : start < leadStart
          ? plan.leadDryingHours === 0
          : start >= leadFinish + plan.leadDryingHours * HOUR;
    });
  const gap = (day: string) => Math.abs(Date.parse(day) - Date.parse(lead.day));
  fits.sort(
    (a, b) => b.bookedMinutes - a.bookedMinutes || gap(a.day) - gap(b.day) || a.day.localeCompare(b.day),
  );
  const packer = await packerSettings(scope);
  const ranked = packer
    ? await packedPlaceOrder(
        scope,
        jobId,
        [plan.partnerPartyId],
        fits.map((half) => ({ ...half, minutes: plan.partnerDiaryMinutes })),
        now,
        packer.strategy,
      )
    : fits;
  for (const half of ranked) {
    const slot = half.slot as DiarySlot;
    if (await tenantGave(scope, jobId, half.day, slot)) return { day: half.day, slot };
  }
  return null;
}

/** Whether a day and part of it are among those the customer may book, the days a tenant gave included. */
async function tenantGave(
  scope: BusinessScope,
  jobId: string,
  day: string,
  slot: DiarySlot,
): Promise<boolean> {
  const kept = await keptToTenantDays(scope, jobId, {
    dates: [{ day, slots: [slot] }],
    nextWorkingDay: null,
  });
  return kept.dates.length > 0;
}

/**
 * The days a customer may book as two visits (Pick a Day, and the days a tenant gave): each plan's
 * lead's open days for the lead's lines, on which the lead has no other work, in the part of the day the
 * hold will give the lead, and the partner has a visit the rules of `secondVisitFor` allow. The same test
 * `holdTeamDay` makes under the diary locks.
 */
export async function twoVisitDiaryDates(
  scope: BusinessScope,
  jobId: string,
  minutes: number,
  now: Date,
  evenings = false,
): Promise<Array<{ day: string; slots: DiarySlot[] }>> {
  const plans = await twoVisitPlansFor(scope, jobId, now, minutes);
  if (!plans) return [];
  const window = await windowFor(scope, jobId, now);
  const own = await loadJobBooking(scope, jobId);
  const ignored = own?.status === 'held' ? own.id : undefined;
  const out = new Map<string, { day: string; slots: DiarySlot[] }>();
  for (const plan of plans) {
    const { dates } = await quoteDiary(
      scope,
      plan.leadPartyId,
      plan.leadDiaryMinutes,
      now,
      undefined,
      evenings,
    );
    for (const { day, slots } of dates) {
      if (day > window.through) continue;
      if (!(await leadDayEmpty(scope, { leadPartyId: plan.leadPartyId, day, ignoreBookingId: ignored }, now)))
        continue;
      for (const open of slots as DiarySlot[]) {
        if (open === 'evening') continue;
        // The page sells a whole day for more than a half's work; the lead's own part may be a half of it.
        const sold: DiarySlot = minutes > SLOT_CAPACITY_MIN.am ? 'full_day' : open;
        if (out.get(day)?.slots.includes(sold)) continue;
        const placed = await twoVisitPlacement(
          scope,
          jobId,
          plan,
          { day, sold, open: slots as DiarySlot[] },
          now,
          window,
          ignored,
        );
        if (!placed) continue;
        out.set(day, { day, slots: [...(out.get(day)?.slots ?? []), sold] });
      }
    }
  }
  return [...out.values()].sort((a, b) => a.day.localeCompare(b.day));
}
