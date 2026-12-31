import type { StateConfigEntry } from '@handy-os/contracts';

/**
 * The booking skill reads no chat stage of its own: a booked job's chat stays the job-day skill's, and
 * the clock, the handyman's taps and a customer's changed contact wake the booking skill's tools
 * (`SKILLS.booking`). They mount in no turn, so this block lists none. Its rules are in `notes.md`
 * beside this file and in `@handy-os/orchestration`'s `booking-skill.ts` and the worker's `booking.ts`.
 */
export const BOOKING_STAGES: readonly StateConfigEntry[] = [];
