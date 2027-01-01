import type { StateConfigEntry } from '@handy-os/contracts';

/**
 * The team skill reads no chat stage and takes no card from Ben's pile: a clock wakes it
 * (`apps/worker/src/team.ts`), and so does a photo a handyman sends back after an ask
 * (`apps/worker/src/team-paper.ts`). Its five tools are in the skill register, its readers are
 * `@handy-os/orchestration`'s `team-skill.ts` and `team-paper.ts`, its steps and fixed words are
 * `@handy-os/contracts`'s `team.ts` and `team-paper.ts`, and `notes.md` says what it does.
 */
export const TEAM_STAGES: readonly StateConfigEntry[] = [];
