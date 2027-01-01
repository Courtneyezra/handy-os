import type { StateConfigEntry } from '@handy-os/contracts';

/**
 * The money skill reads no chat stage: a payment or the clock wakes it on money cards, so it has no
 * stage block and mounts no chat tool. Its tool (`match_payment`) is in the skill register, and its
 * rules are in `notes.md` beside this file and in `@handy-os/orchestration`'s `money-match.ts`.
 */
export const MONEY_STAGES: readonly StateConfigEntry[] = [];
