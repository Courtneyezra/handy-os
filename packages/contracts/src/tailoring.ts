/**
 * The test of today's tailoring against a standard version (HAO-1096, Part 1). A customer is placed
 * once, when their first conversation opens, as `tailored` (every cue they said is answered, as the
 * desk does today) or `standard` (what a customer who said nothing gets: the standard page order and
 * opening, no cue lines, replies not matched to formality and length, the founder's fixed reminder
 * words). The share placed `standard` is the `desk.tailoring` setting.
 */
import { z } from 'zod';

export const TAILORING_SETTING = 'desk.tailoring';
export const TAILORING_VERSIONS = ['tailored', 'standard'] as const;
export type TailoringVersion = (typeof TAILORING_VERSIONS)[number];
export const TailoringVersion = z.enum(TAILORING_VERSIONS);

/** The share the captain chose: one customer in two sees the standard version. */
export const DEFAULT_STANDARD_PERCENT = 50;

/**
 * On at one in two unless a saved row says otherwise, so no customer who wrote before `since` is
 * placed or counted. `since` is when counting began: only a customer whose first message came at or
 * after it is placed. Turning it off stops new placements and
 * leaves a placed customer where they are.
 */
export const TailoringSetting = z.strictObject({
  enabled: z.boolean(),
  standardPercent: z.number().int().min(0).max(100),
  since: z.iso.datetime().nullable(),
});
export type TailoringSetting = z.infer<typeof TailoringSetting>;

/**
 * Where the test counts from, unless a saved row says otherwise (a founder's save keeps it): from this
 * moment, or from the release if that comes later, one in two sees the standard version (the captain's choice, HAO-1102).
 */
export const TAILORING_STARTS = '2026-12-15T00:00:00.000Z';

export const DEFAULT_TAILORING: TailoringSetting = {
  enabled: true,
  standardPercent: DEFAULT_STANDARD_PERCENT,
  since: TAILORING_STARTS,
};

/** How a case file was placed, kept on its record. Ids and flags only. */
export const CasePlacement = z.strictObject({
  version: TailoringVersion,
  at: z.iso.datetime(),
  /** A tenant's repair a landlord pays for: shown the tailored version whatever `version` is, and left out of the comparison. */
  excluded: z.literal(true).optional(),
});
export type CasePlacement = z.infer<typeof CasePlacement>;
