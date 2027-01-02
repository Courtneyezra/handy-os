/**
 * Team days (HAO-876, Part 3): a job is booked to two handymen on one day only when no single handyman
 * can do it in the customer's time frame. Off by default: `allocation.team_days` reads `off`, and then
 * nothing here answers.
 *
 * The lead takes every line they have a yes for, the partner takes the rest, and the partner's part is
 * one day at most, on the lead's first day (`teamSplits`, pure, in @handy-os/domain). A line is never
 * split. The lead holds the job's one booking, for the whole job's minutes as for any job; the partner's
 * part is a row the resolver counts in their diary while that booking stands (`placeTeamPart`).
 *
 * The customer pays what an empty day costs, not what the partner's route would save: a team day is
 * offered only on a day the lead has no other job, so its route band is the empty day's whatever the
 * partner's day holds. Nothing here changes that band or any price.
 *
 * Not built yet, and why it stays off: the partner's pay, their own visit notice, hand-back and repost
 * per part. Until they are, the lead's agreed pay covers the whole job.
 */
import { customerWindow, teamSplits, type TeamSplit } from '@handy-os/domain';
import { type BusinessScope } from '@handy-os/db';
import { onSiteMinutes } from '@handy-os/quoting';
import {
  diaryMinutes,
  jobNeeds,
  PARTNER_MINUTES_MAX,
  quoteDiary,
  teamCandidates,
  ukDay,
  type NeededLine,
} from '@handy-os/scheduling';
import { eligibleHandymen } from './places';
import { readTeamDays } from './settings';

/** The most splits weighed for one job: the lead does most of the work, so the first few are the ones. */
const SPLITS_WEIGHED = 5;

export interface TeamSplitPlan extends TeamSplit {
  /** The partner's diary minutes, with a materials trip where a line of theirs needs one. */
  partnerDiaryMinutes: number;
}

/**
 * The ways two handymen could share this job, best first, while team days are on and no single
 * handyman can do it in the customer's time frame. Null otherwise, and whenever no pair has a yes for
 * every line.
 */
export async function teamPlansFor(
  scope: BusinessScope,
  jobId: string,
  minutes: number,
  now: Date,
): Promise<TeamSplitPlan[] | null> {
  if ((await readTeamDays(scope)) === 'off') return null;
  const { lines, candidates } = await teamCandidates(scope, jobId, now);
  if (!lines.length) return null;
  const splits = teamSplits(
    lines.map((line) => ({ id: line.id, minutes: line.minutes + line.allowanceMinutes })),
    candidates,
    PARTNER_MINUTES_MAX,
  );
  if (!splits.length) return null;
  if (await singleCanDo(scope, jobId, minutes, now)) return null;
  const byId = new Map(lines.map((line) => [line.id, line]));
  const plans: TeamSplitPlan[] = [];
  for (const split of splits.slice(0, SPLITS_WEIGHED)) {
    const own: NeededLine[] = split.partnerLineIds.map((id) => byId.get(id)!);
    const partnerDiaryMinutes = await diaryMinutes(scope, onSiteMinutes(own), own);
    if (partnerDiaryMinutes <= PARTNER_MINUTES_MAX) plans.push({ ...split, partnerDiaryMinutes });
  }
  return plans.length ? plans : null;
}

/**
 * Whether one handyman who may take the whole job has a day for it inside the customer's time frame:
 * the rule that keeps a team day to the jobs that need one.
 */
export async function singleCanDo(
  scope: BusinessScope,
  jobId: string,
  minutes: number,
  now: Date,
): Promise<boolean> {
  const window = customerWindow((await jobNeeds(scope, jobId)).customerTimeframe, ukDay(now));
  for (const handyman of await eligibleHandymen(scope, jobId, now)) {
    const { dates } = await quoteDiary(scope, handyman.partyId, Math.max(minutes, 1), now);
    if (dates.some((date) => window.whole || date.day <= window.through)) return true;
  }
  return false;
}
