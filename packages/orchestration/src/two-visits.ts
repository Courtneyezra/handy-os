/**
 * Two visits (HAO-876, Part 4), as a foundation only: the candidate halves and timings for a job no single
 * handyman can do, when no team day is open to the customer, as two visits on two days. Off by default
 * (`allocation.two_visits`); nothing calls this yet.
 *
 * `twoVisitCandidates` only reads, and certifies nothing: it is no verdict that a day is bookable, and it
 * weighs no route, dependency or drying wait. Every time in it comes from the diary's own periods for each
 * handyman and day (their hours and lunch gap), never the standard day.
 */
import { customerWindow, type CustomerWindow } from '@handy-os/domain';
import { type DiarySlot } from '@handy-os/contracts';
import { type BusinessScope } from '@handy-os/db';
import {
  addDays,
  bookedStart,
  jobNeeds,
  keptToTenantDays,
  leadDayEmpty,
  partnerHalves,
  quoteDiary,
  SECOND_VISIT_WINDOW_DAYS,
  SLOT_CAPACITY_MIN,
  ukDay,
  visitFinish,
  workingHoursOn,
} from '@handy-os/scheduling';
import { barEnds } from './allocation';
import { readTwoVisits } from './settings';
import { sharedPlansFor, teamDiaryDates, type TeamSplitPlan } from './team-days';

const HOUR = 3_600_000;

/**
 * Whether two visits may be sold on this booking: Pick a Day, and the days a tenant gave, never Let us
 * pick, Priority or an emergency's any-day booking. Decided at the first attempt and kept on the claim.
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
 * The customer's window for a job. A done-by date is a hard end: the window's own two-day minimum does
 * not move it, for it bounds both visits.
 */
export async function windowFor(scope: BusinessScope, jobId: string, now: Date): Promise<CustomerWindow> {
  const { customerTimeframe } = await jobNeeds(scope, jobId);
  const window = customerWindow(customerTimeframe, ukDay(now));
  const byDate = customerTimeframe?.urgency === 'by_date' ? customerTimeframe.byDate : undefined;
  return byDate && byDate < window.through ? { ...window, through: byDate, whole: false } : window;
}

/** Whether the customer may book this day and part of it: the days a tenant gave bind a tenant's repair. */
async function offered(scope: BusinessScope, jobId: string, day: string, slot: DiarySlot): Promise<boolean> {
  const kept = await keptToTenantDays(scope, jobId, {
    dates: [{ day, slots: [slot] }],
    nextWorkingDay: null,
  });
  return kept.dates.length > 0;
}

/**
 * The parts of the day the lead may take for the part the customer agreed, among the lead's open parts, in
 * the order they are tried: a half agreed is that half alone; a whole day agreed for a half's work may be
 * either half; more than a half's work is the whole day, and never for a half agreed.
 */
export function leadHalvesFor(sold: DiarySlot, leadMinutes: number, open: readonly DiarySlot[]): DiarySlot[] {
  if (sold === 'evening') return [];
  if (leadMinutes > SLOT_CAPACITY_MIN.am)
    return sold === 'full_day' && open.includes('full_day') ? ['full_day'] : [];
  const wanted: DiarySlot[] = sold === 'full_day' ? ['am', 'pm'] : [sold];
  return wanted.filter((half) => open.includes(half));
}

export type TwoVisitsRefusal =
  | 'switch_off'
  | 'no_split'
  | 'team_day_open'
  | 'outside_window'
  | 'not_offered'
  | 'no_lead_half'
  | 'no_partner_half';

export interface VisitTiming {
  day: string;
  slot: DiarySlot;
  start: Date;
  finish: Date;
}

/**
 * Candidate halves and timings, never a verdict: `certified` is always false, because no route, dependency
 * or drying wait has been weighed and nothing here says a day may be booked.
 */
export type TwoVisitCandidates =
  | { certified: false; refusal: TwoVisitsRefusal }
  | {
      certified: false;
      refusal: null;
      plan: TeamSplitPlan;
      /** Each half the lead may take, with the partner halves that fall on another day in the window. */
      leads: Array<{
        lead: VisitTiming;
        partners: Array<{
          partner: VisitTiming;
          /** Hours from the lead's finish to the partner's start: negative when the partner comes first. */
          hoursFromLeadFinish: number;
        }>;
      }>;
    };

/**
 * The halves two visits could take on `at.day` in the part of it the customer agreed (`sold`), for the
 * best split only. `minutes`: the whole job's, for the team-day check. `ignoreBookingId`: the job's own
 * held place, read past.
 *
 * Order of the tests: the switch; a split between two handymen; no team day the customer may book anywhere
 * in her window; the lead's day inside the window; the lead's halves, each with nothing else that day, not
 * barred by a late hand-back and allowed by the days a tenant gave as they are recorded; the partner's halves
 * within a week either side, on another day inside the window and the tenant's days.
 */
export async function twoVisitCandidates(
  scope: BusinessScope,
  jobId: string,
  at: { day: string; sold: DiarySlot; minutes: number; ignoreBookingId?: string },
  now: Date,
): Promise<TwoVisitCandidates> {
  const refuse = (refusal: TwoVisitsRefusal): TwoVisitCandidates => ({ certified: false, refusal });
  if ((await readTwoVisits(scope)) === 'off') return refuse('switch_off');
  const plan = (await sharedPlansFor(scope, jobId, now))?.[0];
  if (!plan || plan.leadDiaryMinutes > SLOT_CAPACITY_MIN.full_day) return refuse('no_split');
  const window = await windowFor(scope, jobId, now);
  if (await teamDayOpen(scope, jobId, at.minutes, now, window)) return refuse('team_day_open');
  if (at.day > window.through || at.day <= ukDay(now)) return refuse('outside_window');
  if (
    !(await leadDayEmpty(
      scope,
      { leadPartyId: plan.leadPartyId, day: at.day, ignoreBookingId: at.ignoreBookingId },
      now,
    ))
  )
    return refuse('no_lead_half');
  const { dates } = await quoteDiary(scope, plan.leadPartyId, plan.leadDiaryMinutes, now, at.ignoreBookingId);
  const open = (dates.find((date) => date.day === at.day)?.slots ?? []) as DiarySlot[];
  const leadWindow = await workingHoursOn(scope, plan.leadPartyId, at.day, now, at.ignoreBookingId);
  const bar = await barEnds(scope, plan.leadPartyId, now);
  let refusal: TwoVisitsRefusal = 'no_lead_half';
  const leads: Array<{
    lead: VisitTiming;
    partners: Array<{ partner: VisitTiming; hoursFromLeadFinish: number }>;
  }> = [];
  for (const half of leadHalvesFor(at.sold, plan.leadDiaryMinutes, open)) {
    const start = bookedStart(at.day, half, leadWindow);
    if (bar && bar > start) continue;
    if (!(await offered(scope, jobId, at.day, half))) {
      refusal = 'not_offered';
      continue;
    }
    const lead: VisitTiming = {
      day: at.day,
      slot: half,
      start,
      finish: visitFinish(at.day, half, plan.leadDiaryMinutes, leadWindow),
    };
    const partners = await partnerTimings(scope, jobId, plan, lead, now, window, at.ignoreBookingId);
    if (!partners.length) {
      refusal = 'no_partner_half';
      continue;
    }
    leads.push({ lead, partners });
  }
  return leads.length ? { certified: false, refusal: null, plan, leads } : refuse(refusal);
}

/**
 * Whether a team day is open to this customer anywhere in her window: one she may book (the days a tenant
 * gave, for a tenant's repair) and whose lead, not barred, has the lead's part of the day open. Two visits
 * are the fallback for a window with none, so one such day, on any part of the day, rules them out.
 */
async function teamDayOpen(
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
 * The partner's halves within a week either side of the lead's day, on a different day inside the
 * customer's window and the days a tenant gave, each with its timing on that day's real hours. Weighs no
 * drying, order or route: the caller that certifies a pair must.
 */
async function partnerTimings(
  scope: BusinessScope,
  jobId: string,
  plan: TeamSplitPlan,
  lead: VisitTiming,
  now: Date,
  window: CustomerWindow,
  ignoreBookingId?: string,
) {
  const today = ukDay(now);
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
  const out: Array<{ partner: VisitTiming; hoursFromLeadFinish: number }> = [];
  for (const half of halves) {
    if (half.day === lead.day || half.day <= today || half.day > window.through) continue;
    if (!(await offered(scope, jobId, half.day, half.slot as DiarySlot))) continue;
    const partner: VisitTiming = {
      day: half.day,
      slot: half.slot as DiarySlot,
      start: bookedStart(half.day, half.slot, half.window),
      finish: visitFinish(half.day, half.slot, plan.partnerDiaryMinutes, half.window),
    };
    out.push({ partner, hoursFromLeadFinish: (partner.start.getTime() - lead.finish.getTime()) / HOUR });
  }
  return out.sort(
    (a, b) =>
      a.partner.day.localeCompare(b.partner.day) || a.partner.start.getTime() - b.partner.start.getTime(),
  );
}
