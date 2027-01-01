import type { StateConfigEntry } from '@handy-os/contracts';

/**
 * The team skill reads no chat stage and takes no card from Ben's pile: a clock wakes it
 * (`apps/worker/src/team.ts`). Its four tools are in the skill register, its readers are
 * `@handy-os/orchestration`'s `team-skill.ts`, its steps and fixed words are `@handy-os/contracts`'s
 * `team.ts`, and `notes.md` says what it does.
 */
export const TEAM_STAGES: readonly StateConfigEntry[] = [];
