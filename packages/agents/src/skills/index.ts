/**
 * The skill folders of the one Handy agent. Each folder holds what its skill reads at its stages:
 * the instruction block, the tools mounted, the budgets and the nudges of each state it covers. The
 * register in @handy-os/contracts (`SKILLS`) says which states and tools each skill has; the test
 * beside this file fails when a folder and the register disagree. Skills whose piece has not been
 * built have no folder yet.
 *
 * The standing instructions every turn starts with are in `./handy/standing.ts`. Changing a skill is
 * a pull request, and the signed desk journeys must pass.
 */
import type { SkillId, StateConfigEntry } from '@handy-os/contracts';
import { GROWTH_STAGES } from './growth/stages';
import { AFTERCARE_STAGES } from './aftercare/stages';
import { JOB_DAY_STAGES } from './job-day/stages';
import { LANDLORD_STAGES } from './landlord/stages';
import { MONEY_STAGES } from './money/stages';
import { OUTREACH_PREP_STAGES } from './outreach-prep/stages';
import { QUOTED_STAGES } from './quoted/stages';
import { SCOPING_STAGES } from './scoping/stages';
import { TEAM_STAGES } from './team/stages';
import { WATCH_STAGES } from './watch/stages';

export { LEAD_SYSTEM } from './handy/standing';

/** The stage blocks of every built skill, by skill. */
export const SKILL_STAGES = {
  scoping: SCOPING_STAGES,
  quoted: QUOTED_STAGES,
  job_day: JOB_DAY_STAGES,
  landlord: LANDLORD_STAGES,
  aftercare: AFTERCARE_STAGES,
  watch: WATCH_STAGES,
  money: MONEY_STAGES,
  growth: GROWTH_STAGES,
  outreach_prep: OUTREACH_PREP_STAGES,
  team: TEAM_STAGES,
} as const satisfies Partial<Record<SkillId, readonly StateConfigEntry[]>>;
