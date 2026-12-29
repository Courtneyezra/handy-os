import type { StateConfigEntry } from '@handy-os/contracts';

/**
 * The growth skill reads no chat stage and takes no card from Ben's pile: a weekly clock wakes it
 * (`growth.weekly`, after the measuring agent's run). Its tools (`read_growth`, `draft_page`,
 * `draft_offer`) are in the skill register, its words are `growth-drafter.ts` beside this folder, and
 * what it chooses to draft is `@handy-os/orchestration`'s `growth-skill.ts`, as `notes.md` says.
 */
export const GROWTH_STAGES: readonly StateConfigEntry[] = [];
