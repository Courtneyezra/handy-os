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
 * Two visits (`twoVisitPlansFor`, `allocation.two_visits`) are the fallback where no team day fits: the same
 * lead and partner, the partner on their own later day (`firstSecondVisit`).
 *
 * Not built yet, and why it stays off: the partner's pay, their own visit notice, hand-back and repost
 * per part. Until they are, the lead's agreed pay covers the whole job.
 */
import { customerWindow, teamSplits, type TeamSplit } from '@handy-os/domain';
import { dryingDaysOf } from '@handy-os/contracts';
import { type BusinessScope } from '@handy-os/db';
import { onSiteMinutes } from '@handy-os/quoting';
import { type DiarySlot } from '@handy-os/contracts';
import {
  addDays,
  diaryMinutes,
  firstPartnerVisit,
  jobNeeds,
  leadDayEmpty,
  loadJobBooking,
  partnerFits,
  PARTNER_MINUTES_MAX,
  quoteDiary,
  SECOND_VISIT_WINDOW_DAYS,
  SLOT_CAPACITY_MIN,
  teamCandidates,
  type TeamCandidate,
  ukDay,
  type NeededLine,
} from '@handy-os/scheduling';
import { readTeamDays, readTwoVisits } from './settings';

/** The most splits weighed for one job: the lead does most of the work, so the first few are the ones. */
const SPLITS_WEIGHED = 5;

export interface TeamSplitPlan extends TeamSplit {
  /** The partner's diary minutes, with a materials trip where a line of theirs needs one. */
  partnerDiaryMinutes: number;
  /** The lead's diary minutes for the lines that are not the partner's. */
  leadDiaryMinutes: number;
  /** The whole days the lead's lines must dry before anything is built on them, 0 for none. */
  leadDryingDays: number;
  /** The same for the partner's lines. */
  partnerDryingDays: number;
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
      leadDryingDays: dryingDaysOf(rest.flatMap((line) => line.subcategories)),
      partnerDryingDays: dryingDaysOf(own.flatMap((line) => line.subcategories)),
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
 * A plan for two visits: the lead's lines on one day, then the partner's first free half within a week
 * of it, after the days the lead's work must dry. Null while `allocation.two_visits` is off.
 *
 * The lead's part is one day at most, so "the lead's run" is that day and the week counts from it. A split
 * whose partner's lines need drying but the lead's do not is left out: the partner would have to go first,
 * and the lead holds the job's booking and its first day.
 */
export async function twoVisitPlansFor(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<TeamSplitPlan[] | null> {
  if ((await readTwoVisits(scope)) === 'off') return null;
  const plans = (await sharedPlansFor(scope, jobId, now))?.filter(
    (plan) =>
      plan.leadDiaryMinutes <= SLOT_CAPACITY_MIN.full_day &&
      !(plan.partnerDryingDays > 0 && plan.leadDryingDays === 0),
  );
  return plans?.length ? plans : null;
}

/**
 * The partner's visit for a lead on `leadDay`: the first free half from the day after the lead's work has
 * dried (at least the next day) through a week after it. Null when the partner has none in that time.
 */
export function firstSecondVisit(
  scope: BusinessScope,
  plan: TeamSplitPlan,
  leadDay: string,
  now: Date,
  ignoreBookingId?: string,
) {
  return firstPartnerVisit(
    scope,
    {
      partnerPartyId: plan.partnerPartyId,
      from: addDays(leadDay, Math.max(plan.leadDryingDays, 1)),
      through: addDays(leadDay, SECOND_VISIT_WINDOW_DAYS),
      minutes: plan.partnerDiaryMinutes,
      ...(ignoreBookingId ? { ignoreBookingId } : {}),
    },
    now,
  );
}

/**
 * The days a customer may book as two visits, when no team day takes the same day and part of it: each
 * plan's lead's open days for the lead's lines, on which the lead has no other work and the partner has a
 * visit in the week after. The same test `holdTwoVisits` makes under the diary locks.
 */
export async function twoVisitDiaryDates(
  scope: BusinessScope,
  jobId: string,
  minutes: number,
  now: Date,
  evenings = false,
): Promise<Array<{ day: string; slots: DiarySlot[] }>> {
  const plans = await twoVisitPlansFor(scope, jobId, now);
  if (!plans) return [];
  const taken = new Map(
    (await teamDiaryDates(scope, jobId, minutes, now, evenings)).map((d) => [d.day, d.slots]),
  );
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
      if (!(await firstSecondVisit(scope, plan, day, now, ignored))) continue;
      for (const open of slots as DiarySlot[]) {
        if (open === 'evening') continue;
        const slot: DiarySlot = minutes > SLOT_CAPACITY_MIN.am ? 'full_day' : open;
        if (taken.get(day)?.includes(slot) || out.get(day)?.slots.includes(slot)) continue;
        out.set(day, { day, slots: [...(out.get(day)?.slots ?? []), slot] });
      }
    }
  }
  return [...out.values()].sort((a, b) => a.day.localeCompare(b.day));
}
