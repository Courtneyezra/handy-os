import { z } from 'zod';

/** The same closed lists as the domain's `customer-character.ts`; the API test holds them equal. */
export const CHARACTER_IDS = [
  'stopcock',
  'master_key',
  'clipboard',
  'tape_measure',
  'spirit_level',
  'screwdriver',
  'paintbrush',
] as const;
export const LEVEL_IDS = ['newcomer', 'booked_once', 'returning', 'regular'] as const;

/** What Ben's customer card shows: display only, never read by a price or a message. */
export const CustomerCharacterView = z.object({
  character: z.enum(CHARACTER_IDS),
  level: z.enum(LEVEL_IDS),
  /** One line for Ben on how to talk to them. */
  line: z.string(),
  /** The rule that picked the character. */
  because: z.string(),
  jobsPaid: z.number().int().nonnegative(),
});
export type CustomerCharacterView = z.infer<typeof CustomerCharacterView>;
