/**
 * What the desk answers itself and never hands to Ben, and how often it says the customer's name (the
 * founder's review of production conversations, 26 Nov 2026):
 *
 * - Shock at a price, or haggling over it, is ours to answer (ruling 277), never a complaint.
 * - A question about whether they are talking to AI is ours: introduced as Handy AI, honestly and
 *   warmly, with a ring on offer, never escalated ("Didn't realise I was talking with an AI generated
 *   response provider" went to Ben as a concern, with a stiff reply).
 * - The customer's first name now and then, never in two replies in a row (it was in 6 of 8).
 *
 * Pure: words in, a reason or null out.
 */
import { asksIfRealPerson, complaintMatch, refundMatch, statedComplaintMatch } from '@handy-os/desk';
import { priceShock } from '../../router/case/belts';
import type { LeadCase, LeadMessage } from './types';

const RE_AI_WORD =
  /\b(?:ai|a\.i\.?|bots?|robots?|chat ?bots?|automated|automatic|artificial intelligence|machine|computer|real (?:person|human|people)|human being|actual (?:person|human))\b/i;
const RE_AI_TALK =
  /\b(?:talk\w*|speak\w*|chat\w*|messag\w*|text\w*|realis\w*|realiz\w*|repl(?:y|ies)|respon\w*|generated|is (?:this|it|that)|are (?:you|these)|am i|was i|thought)\b/i;

/** The customer asks, or remarks, whether they are talking to AI or a person; null when not. */
export function aboutAi(text: string): boolean {
  return asksIfRealPerson(text) || (RE_AI_WORD.test(text) && RE_AI_TALK.test(text));
}

const latestCustomer = (c: Pick<LeadCase, 'thread'>): string =>
  c.thread.findLast((m) => m.from === 'customer')?.text ?? '';

/**
 * Why the customer's latest message is ours to answer and not Ben's, or null: shock at the price or a
 * haggle, or a question about AI, with nothing of ours gone wrong in it.
 */
export function ownToAnswer(c: Pick<LeadCase, 'thread'>): 'price_shock' | 'ai_question' | null {
  const text = latestCustomer(c);
  if (!text || statedComplaintMatch(text) || complaintMatch(text) || refundMatch(text)) return null;
  if (priceShock(text)) return 'price_shock';
  if (aboutAi(text)) return 'ai_question';
  return null;
}

/** Words that open or close a sentence beside a name without being one. */
const NOT_NAMES = new Set([
  'Ben',
  'Handy',
  'Services',
  'Hi',
  'Hello',
  'Hey',
  'Thanks',
  'Cheers',
  'Lovely',
  'Great',
  'Perfect',
  'Brilliant',
  'Sorry',
  'Morning',
  'Afternoon',
  'Evening',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
  'There',
  'Mate',
  'Yes',
  'No',
  'Ok',
  'Okay',
  'Right',
  'Sure',
  'So',
  'Just',
  'Also',
  'Absolutely',
  'Good',
  'Fair',
  'Nice',
  'Understood',
  'Noted',
  'Of',
  'And',
  'But',
  'Unfortunately',
  'Honestly',
]);

/**
 * The names a reply calls the customer by: "Hi Sarah", "Thanks Sarah,", "Sarah, ..." at a sentence's
 * head, ", Sarah." at its end. Capitalised words only, never our own names or a greeting.
 */
export function namesAddressed(text: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /(?:^|[.!?]\s+|\n)(?:hi|hey|hello|thanks|thank you|cheers|morning|afternoon|evening|no worries|no problem|lovely|great|perfect|brilliant|sorry|ok|okay|right)[,!]?\s+([A-Z][a-z'’-]+)\b/gi,
    /(?:^|[.!?]\s+|\n)([A-Z][a-z'’-]+),\s/g,
    /,\s*([A-Z][a-z'’-]+)\s*(?:[.!?]|\p{Extended_Pictographic}|$)/gmu,
  ];
  for (const pattern of patterns)
    for (const match of text.matchAll(pattern)) {
      const name = match[1]!;
      if (/^[A-Z]/.test(name) && !NOT_NAMES.has(name)) found.add(name);
    }
  return [...found];
}

/** The name the last reply called them by, which this reply says again, or null. */
export function nameAgain(c: Pick<LeadCase, 'thread'>, text: string): string | null {
  const last = c.thread.findLast((m) => m.from === 'agent');
  if (!last) return null;
  return (
    namesAddressed(last.text).find((name) =>
      new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text),
    ) ?? null
  );
}

/** A customer unsure what to film: "what do you want me to film?", "not sure what you mean". */
const RE_VIDEO_UNSURE =
  /\b(?:what (?:do|would|should) (?:you|i)\b[^.?!\n]{0,30}\b(?:film|video|show|see|send|want)|not sure (?:what|how|which)|what do you mean|how do i (?:film|send|do)|which (?:bit|part|wall)|what (?:bit|part)|don'?t (?:understand|get it|know what))\b/i;

/** The video asks on a thread: our messages that ask for a photo or a video. */
const RE_VIDEO_ASK = /\b(?:video|photo|picture|pic)s?\b/i;

/**
 * After the one video ask, the customer's latest message says they are unsure what to film: the ask
 * is explained once more (the founder, 26 Nov 2026), and only once.
 */
export function unsureOfVideo(c: Pick<LeadCase, 'thread'>): boolean {
  const asks = c.thread.filter(
    (m: LeadMessage) => (m.from === 'agent' || m.from === 'ben') && RE_VIDEO_ASK.test(m.text),
  );
  if (asks.length !== 1) return false;
  const latest = c.thread.findLast((m) => m.from === 'customer');
  return !!latest && latest.n > asks[0]!.n && RE_VIDEO_UNSURE.test(latest.text);
}
