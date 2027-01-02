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
 * Not built yet, and why it stays off: the partner's pay, their own visit notice, hand-back and repost
 * per part. Until they are, the lead's agreed pay covers the whole job.
 */
import { customerWindow, teamSplits, type TeamSplit } from '@handy-os/domain';
import { dryingHoursOf } from '@handy-os/contracts';
import { type BusinessScope } from '@handy-os/db';
import { onSiteMinutes } from '@handy-os/quoting';
import { type DiarySlot } from '@handy-os/contracts';
import {
  bookedStart,
  diaryMinutes,
  jobNeeds,
  leadDayEmpty,
  loadJobBooking,
  partnerFits,
  PARTNER_MINUTES_MAX,
  quoteDiary,
  SLOT_CAPACITY_MIN,
  teamCandidates,
  type TeamCandidate,
  ukDay,
  type NeededLine,
} from '@handy-os/scheduling';
import { barEnds, packerSettings } from './allocation';
import { readTeamDays } from './settings';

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
  /** The trades of the lead's lines and of the partner's, to tell which visit a recorded task belongs to. */
  leadSkills: string[];
  partnerSkills: string[];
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
 * whether on one day (team days) or on two (`placeTwoVisits`), with neither setting asked.
 */
export async function sharedPlansFor(
  scope: BusinessScope,
  jobId: string,
  now: Date,
  /** Asked of each split's lead before the splits weighed are cut: a lead who cannot be held must not use one up. */
  leadUsable?: (leadPartyId: string) => Promise<boolean>,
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
  const weighed: typeof splits = [];
  for (const split of splits) {
    if (weighed.length === SPLITS_WEIGHED) break;
    if (!leadUsable || (await leadUsable(split.leadPartyId))) weighed.push(split);
  }
  for (const split of weighed) {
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
      leadSkills: [...new Set(rest.map((line) => line.skill))],
      partnerSkills: [...new Set(own.map((line) => line.skill))],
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
  const packer = holdable ? await packerSettings(scope) : null;
  for (const plan of plans) {
    const bar = holdable ? await barEnds(scope, plan.leadPartyId, now, packer) : null;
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
        if (bar && bar > bookedStart(day, leadSlotFor(slot, plan.leadDiaryMinutes))) continue;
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
