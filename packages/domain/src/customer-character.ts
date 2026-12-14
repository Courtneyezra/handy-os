/**
 * The tool character Ben's customer card shows for a customer, and the level beside it. Display only:
 * nothing here reaches a price, a message or a queue. Pure, so the rules read in one place.
 *
 * The character is the first rule below that fits; the level counts jobs they have paid for and never
 * goes down. HAO-1101's approved plan is the source of the cast, the order and the lines.
 */

export const CHARACTER_IDS = [
  'stopcock',
  'master_key',
  'clipboard',
  'tape_measure',
  'spirit_level',
  'screwdriver',
  'paintbrush',
] as const;
export type CharacterId = (typeof CHARACTER_IDS)[number];

export const LEVEL_IDS = ['newcomer', 'booked_once', 'returning', 'regular'] as const;
export type LevelId = (typeof LEVEL_IDS)[number];

export interface CharacterInput {
  /** Their urgency in the picture, and whether the job it is about is still unbooked. */
  urgent: boolean;
  unbooked: boolean;
  /** A landlord or letting agent, from the picture or the record (a home they let, the plan). */
  landlordOrAgent: boolean;
  businessPremises: boolean;
  /** They said they are comparing prices, on a budget or want the best price. */
  priceMinded: boolean;
  detail: 'concise' | 'standard' | 'detailed' | null;
  style: 'casual' | 'neutral' | 'formal' | null;
  /** Jobs they have paid something toward. */
  jobsPaid: number;
}

export interface CharacterReading {
  character: CharacterId;
  level: LevelId;
  /** The rule that picked it, in words Ben can read. */
  because: string;
}

export const levelOf = (jobsPaid: number): LevelId =>
  jobsPaid >= 5 ? 'regular' : jobsPaid >= 2 ? 'returning' : jobsPaid >= 1 ? 'booked_once' : 'newcomer';

export function characterOf(input: CharacterInput): CharacterReading {
  const level = levelOf(input.jobsPaid);
  const pick = (character: CharacterId, because: string): CharacterReading => ({ character, level, because });
  if (input.urgent && input.unbooked) return pick('stopcock', 'Urgent or unsafe, and not booked yet.');
  if (input.landlordOrAgent) return pick('master_key', 'A landlord or letting agent.');
  if (input.businessPremises) return pick('clipboard', 'Work at business premises.');
  if (input.priceMinded) return pick('tape_measure', 'Comparing prices or on a budget.');
  if (input.style === 'formal' || input.detail === 'detailed')
    return pick('spirit_level', 'Writes formally or asks for detail.');
  if (input.style === 'casual' && input.detail !== 'detailed')
    return pick('screwdriver', 'Writes casually and briefly.');
  return pick('paintbrush', 'Everyone else.');
}

/** One line for Ben on how to talk to this customer; the words are the character's, not the customer's. */
export const CHARACTER_LINES: Record<CharacterId, string> = {
  stopcock: 'Safety and speed first: say when someone can come, and keep it short.',
  master_key: 'Talk access, tenants and paperwork; they want it dealt with, not explained.',
  clipboard: 'Confirm hours, access and who signs; give a clear invoice trail.',
  tape_measure: 'Show what the price covers and why; do not pad the message.',
  spirit_level: 'Full courteous sentences, exact details and dates; answer every point.',
  screwdriver: 'Keep it relaxed and brief; a warm word and a clear next step.',
  paintbrush: 'Friendly and plain; ask one thing at a time.',
};

export const CHARACTER_NAMES: Record<CharacterId, string> = {
  stopcock: 'Stopcock',
  master_key: 'Master Key',
  clipboard: 'Clipboard',
  tape_measure: 'Tape Measure',
  spirit_level: 'Spirit Level',
  screwdriver: 'Screwdriver',
  paintbrush: 'Paintbrush',
};

export const LEVEL_NAMES: Record<LevelId, string> = {
  newcomer: 'Newcomer',
  booked_once: 'Booked once',
  returning: 'Returning',
  regular: 'Regular',
};
