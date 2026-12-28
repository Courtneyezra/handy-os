import type { StateConfigEntry } from '@handy-os/contracts';

/**
 * The watch skill reads no chat stage: the clock wakes it on work nobody owns, so it has no stage
 * block and mounts no chat tool. Its tools (`close_quiet_chat`, `clear_moot_hold`) are in the skill
 * register, and its rules are in `notes.md` beside this file and in `@handy-os/orchestration`'s `watch.ts`.
 */
export const WATCH_STAGES: readonly StateConfigEntry[] = [];
