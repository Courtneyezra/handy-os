import type { StateConfigEntry } from '@handy-os/contracts';

/**
 * The outreach prep skill reads no chat stage and takes no card from Ben's pile: a clock wakes it
 * (`apps/worker/src/outreach.ts`). Its four tools are in the skill register, its record is
 * `@handy-os/orchestration`'s `outreach.ts`, its steps and fixed words are `@handy-os/contracts`'s
 * `outreach.ts`, and `notes.md` says what it does.
 */
export const OUTREACH_PREP_STAGES: readonly StateConfigEntry[] = [];
