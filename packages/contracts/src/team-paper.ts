/**
 * A paper a handyman sends back (the team skill, HAO-1113 piece 6): after the skill asked him for his
 * insurance certificate or Gas Safe card, the photo he sends on WhatsApp is read by the photo model
 * (`PaperReading`) and code decides what it is worth (`judgeReturnedPaper`). The model only reads;
 * nothing it says is kept but the kind of paper and what code made of it.
 *
 *   insurance   a certificate in his name that ends later than the day on his file, and not absurdly
 *               far off, becomes his new insured-until day.
 *   gas_safe    a card counts only once Ben has checked the register (it has no API), so a photo is
 *               only ever sent on to that check, with both sides, as the app's Me tab sends it.
 *
 * Anything else changes nothing on his file, and he is asked once for a clear photo.
 */
import { z } from 'zod';
import type { PaperworkItem } from './team';

/** What the photo model reads off a paper he sent back. Null for anything it could not read clearly. */
export const PaperReading = z.object({
  paper: z.enum(['insurance', 'gas_safe', 'other']),
  /** The name of whoever is insured or carded, as printed. Compared and dropped, never kept. */
  holder: z.string().trim().min(1).max(200).nullable(),
  /** The last day the cover or the registration runs, as printed. */
  endsOn: z.iso.date().nullable(),
  /** Which side of a Gas Safe card: the front carries the licence number and his name. */
  side: z.enum(['front', 'back']).nullable(),
  /** The seven-digit licence number on the front of a Gas Safe card. Passed on, never kept in an event. */
  licence: z
    .string()
    .regex(/^[0-9]{7}$/)
    .nullable(),
});
export type PaperReading = z.infer<typeof PaperReading>;

/** What code made of one photo, as the record keeps it. */
export const RETURNED_PAPER_OUTCOMES = [
  'insurance_taken',
  'gas_side_kept',
  'gas_sent_for_check',
  'unreadable',
  'not_asked',
  'not_his',
  'not_later',
  'too_far',
] as const;
export type ReturnedPaperOutcome = (typeof RETURNED_PAPER_OUTCOMES)[number];

export type PaperRefusal = Extract<
  ReturnedPaperOutcome,
  'unreadable' | 'not_asked' | 'not_his' | 'not_later' | 'too_far'
>;

export const RETURNED_PAPER_LIMITS = {
  /**
   * A policy runs a year; one ending more than this many days off is a misread year, not a renewal.
   * Eighteen months leaves room for a policy renewed early or written for longer than a year.
   */
  longestCoverDays: 550,
  /** Photos read for one ask at most: a handyman sending a whole camera roll costs five readings. */
  readsPerAsk: 5,
} as const;

export interface ReturnedPaperContext {
  /** The papers the last ask named: only those are taken. */
  askedFor: readonly PaperworkItem[];
  /** The last day his insurance covers on file now, or null when none is. */
  insuredUntil: string | null;
  /** His name as the business holds it. */
  name: string;
}

export type PaperJudgement =
  | { take: 'insurance'; endsOn: string }
  | { take: 'gas_safe'; side: 'front'; licence: string }
  | { take: 'gas_safe'; side: 'back' }
  | { refuse: PaperRefusal };

const DAY_MS = 24 * 60 * 60_000;

/** Lower-case words of letters only, accents and apostrophes dropped: "O'Brien-Smith" is obrien, smith. */
function wordsOf(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/['’]/g, '')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
}

/**
 * The paper is his when his surname, the last word of his name, is a word of the name printed on it:
 * "J Smith" and "Smith Property Repairs" are John Smith's, "Jones Ltd" is not. A certificate in a
 * trading name with no surname in it is refused, and the photo goes no further.
 */
export function paperIsHis(holder: string, name: string): boolean {
  const surname = wordsOf(name).at(-1);
  return !!surname && wordsOf(holder).includes(surname);
}

/** What one reading is worth. `confidence` is the model's own; a low one is never taken. */
export function judgeReturnedPaper(
  reading: PaperReading | null,
  confidence: 'low' | 'medium' | 'high' | null,
  context: ReturnedPaperContext,
  today: string,
): PaperJudgement {
  if (!reading || confidence === 'low' || reading.paper === 'other') return { refuse: 'unreadable' };
  if (!context.askedFor.includes(reading.paper)) return { refuse: 'not_asked' };
  if (reading.paper === 'gas_safe') {
    if (reading.side === 'back') return { take: 'gas_safe', side: 'back' };
    if (reading.side !== 'front' || !reading.licence || !reading.holder) return { refuse: 'unreadable' };
    if (!paperIsHis(reading.holder, context.name)) return { refuse: 'not_his' };
    return { take: 'gas_safe', side: 'front', licence: reading.licence };
  }
  if (!reading.holder || !reading.endsOn) return { refuse: 'unreadable' };
  if (!paperIsHis(reading.holder, context.name)) return { refuse: 'not_his' };
  if (reading.endsOn < today || (context.insuredUntil && reading.endsOn <= context.insuredUntil))
    return { refuse: 'not_later' };
  const furthest = new Date(
    Date.parse(`${today}T00:00:00Z`) + RETURNED_PAPER_LIMITS.longestCoverDays * DAY_MS,
  )
    .toISOString()
    .slice(0, 10);
  if (reading.endsOn > furthest) return { refuse: 'too_far' };
  return { take: 'insurance', endsOn: reading.endsOn };
}

const LONG_DAY = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

/** `2028-03-14` as 14 March 2028. */
const dayWords = (day: string) => LONG_DAY.format(new Date(`${day}T00:00:00Z`));

const hello = (firstName: string | null) => `Thanks ${firstName ?? 'there'}`;

/**
 * The fixed line after the photos of one message he sent back. It names the day now on his file, so he
 * can see a misread one, and promises nothing about work.
 */
export function returnedPaperWords(
  firstName: string | null,
  reply:
    | { said: 'insurance_taken'; endsOn: string }
    | { said: 'gas_sent_for_check' }
    | { said: 'gas_other_side' }
    | { said: 'refused'; paper: 'insurance' | 'gas_safe' },
): string {
  switch (reply.said) {
    case 'insurance_taken':
      return `${hello(firstName)}, we have updated your insurance on file: it now runs until ${dayWords(reply.endsOn)}.`;
    case 'gas_sent_for_check':
      return `${hello(firstName)}, we have both sides of your Gas Safe card. Ben will check it against the register.`;
    case 'gas_other_side':
      return `${hello(firstName)}. Please send a photo of the other side of your Gas Safe card too.`;
    case 'refused':
      return `${hello(firstName)}. We could not take that photo as your renewed ${
        reply.paper === 'insurance' ? 'insurance certificate' : 'Gas Safe card'
      }. Please send a clear photo of the whole ${
        reply.paper === 'insurance' ? 'certificate' : 'card'
      }, in your name and showing the date it ends.`;
  }
}
