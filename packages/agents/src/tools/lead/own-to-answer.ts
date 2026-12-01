/**
 * What the desk answers itself and never hands to Ben, and how often it says the customer's name (the
 * founder's review of production conversations, 26 Nov 2026):
 *
 * - Shock at a price, or haggling over it, is ours to answer (ruling 277), never a complaint.
 * - A question about whether they are talking to AI is ours: introduced as Handy AI, honestly and
 *   warmly, with a ring on offer, never escalated ("Didn't realise I was talking with an AI generated
 *   response provider" went to Ben as a concern, with a stiff reply).
 * - A question about who or what priced their quote is an AI question too, answered with the fixed
 *   sentence for who approved the price (the founder, 30 Nov 2026: "say AI only when asked").
 * - The customer's first name now and then, never in two replies in a row (it was in 6 of 8).
 *
 * Pure: words in, a reason or null out.
 */
import { asksIfRealPerson, complaintMatch, refundMatch, statedComplaintMatch } from '@handy-os/desk';
import type { QuotePricedBy } from '@handy-os/quoting';
import { priceShock } from '../../router/case/belts';
import type { LeadCase, LeadMessage } from './types';

const RE_AI_WORD =
  /\b(?:ai|a\.i\.?|bots?|robots?|chat ?bots?|automated|automatic|artificial intelligence|machine|computer|real (?:person|human|people)|human being|actual (?:person|human))\b/i;
const RE_AI_TALK =
  /\b(?:talk\w*|speak\w*|chat\w*|messag\w*|text\w*|realis\w*|realiz\w*|repl(?:y|ies)|respon\w*|generated|is (?:this|it|that)|are (?:you|these)|am i|was i|thought)\b/i;

// The pieces of a question about who or what priced a quote. Each pattern asks about pricing already
// done: a wish for a person ("can a real person price this?") must still reach Ben, so none matches it.
const PRICE = String.raw`(?:price|prices|pricing|quote|quotes|quotation|estimate|figure)`;
const PRICED = String.raw`(?:priced|quoted|worked(?: (?:this|that|it|(?:the|my|your) ${PRICE}))? out|calculated)`;
const MACHINE = String.raw`(?:ai|a\.i\.?|artificial intelligence|computer|machine|system|software|algorithm|bot|robot|chat ?gpt)`;
const PERSON = String.raw`(?:(?:real|actual|live) (?:person|human|people)|person|human(?: being)?)`;
const BY = String.raw`(?:by|from|using) (?:(?:an?|the|some) )?(?:${MACHINE}|${PERSON})`;
const HOW_AUTOMATIC = String.raw`(?:automated|automatic|(?:ai|computer)[- ]generated)`;

const RE_WHO_PRICED = [
  // "Who worked out this price?", "who priced it?"
  String.raw`\bwho(?:'s| has| have)? (?:(?:actually|even) )?(?:priced|quoted) (?:this|that|it|me\b|my|the|our)`,
  String.raw`\bwho(?:'s| has| have)? (?:(?:actually|even) )?(?:works|worked|came|calculated|decided|set|did|does|made|wrote|put) (?:(?:out|up|with|together) )*(?:(?:this|that|the|my|your|our) )?${PRICE}\b`,
  // "Is the price from AI?", "Was my quote done by AI?", "my quote was done by a computer, wasn't it?"
  String.raw`\b(?:is|was|were|are|has|have) (?:(?:this|that|the|my|your|these) )?${PRICE}\b[^.?!]{0,30}\b${BY}\b`,
  String.raw`\b${PRICE}s? (?:is|was|were|are|has been) [^.?!]{0,20}?\b${BY}\b`,
  // "Was this priced by a person?"
  String.raw`\b(?:is|was|were|are|has|have|did)\b[^.?!]{0,25}\b${PRICED}\b[^.?!]{0,15}\b${BY}\b`,
  // "Did a person price this or a computer?", "Was it AI that priced it?"
  String.raw`\b(?:did|has|have|was it|is it) (?:(?:an?|the|some) )?(?:${MACHINE}|${PERSON}) (?:(?:that|who|which) )?(?:(?:actually|even) )?(?:price|priced|quote|quoted|work(?:ed)?(?: (?:this|that|it|(?:the|my|your) ${PRICE}))? out|calculated?)\b`,
  String.raw`\b(?:you|handy) (?:(?:just|actually) )?(?:use|used|uses|using) (?:(?:an?|the|some) )?${MACHINE}\b[^.?!]{0,25}\b(?:pric\w*|quot\w*|work\w* (?:this|that|it|(?:the|my|your) ${PRICE}) out)`,
  // "Is this price automated?", "Is this an automated quote?", "Is that quote AI generated?"
  String.raw`\b${PRICE} (?:(?:is|was|are|were|been|just|actually|all) )*(?:${HOW_AUTOMATIC}|(?:priced|quoted|generated|worked out|calculated|produced|done|made) automatically|automatically (?:priced|quoted|generated|worked out|calculated|produced|done|made))\b`,
  String.raw`\b(?:is|was) (?:this|that|it|my|the|your) (?:an? )?(?:${HOW_AUTOMATIC}|ai|computer|bot|robot) ${PRICE}\b`,
  String.raw`\b(?:is|was) (?:this|that|the|my|your) ${PRICE} (?:(?:just|actually) )?(?:an? )?(?:ai|a computer|a bot|a robot)\b`,
  // "Did a real person look at my photos?"
  String.raw`\b(?:did|has|have|was it|is it) (?:an? )?${PERSON} (?:(?:that|who) )?(?:(?:actually|even|ever) )?(?:look(?:ed)? at|see|seen|saw|check(?:ed)?|review(?:ed)?|view(?:ed)?)\b[^.?!]{0,20}\b(?:photos?|videos?|pictures?|pics?|job|${PRICE})\b`,
].map((source) => new RegExp(source, 'i'));

/** "Person or computer", either way round; about the price only when the sentence says so. */
const RE_PERSON_OR_MACHINE = new RegExp(
  String.raw`\b(?:${PERSON}\b[^.?!]{0,30}\bor\b[^.?!]{0,15}\b(?:${MACHINE}|automated|automatic)|(?:${MACHINE}|automated|automatic)\b[^.?!]{0,30}\bor\b[^.?!]{0,15}\b${PERSON})\b`,
  'i',
);
const RE_PRICE_TALK = /\b(?:pric\w*|quot\w*|estimate)\b/i;

/**
 * The customer asks who or what priced their quote, or whether a person looked at what they sent. A
 * sentence with "yet" in it is chasing a quote that is due, not asking about one.
 */
export function asksWhoPriced(text: string): boolean {
  return text
    .replace(/’/g, "'")
    .split(/(?<=[.?!])\s+|\n+/)
    .some((sentence) => {
      const s = sentence.replace(/\s+/g, ' ');
      return (
        !/\byet\b/i.test(s) &&
        (RE_WHO_PRICED.some((re) => re.test(s)) || (RE_PERSON_OR_MACHINE.test(s) && RE_PRICE_TALK.test(s)))
      );
    });
}

/** The customer asks, or remarks, about AI: whether they are talking to it, or it priced their job. */
export function aboutAi(text: string): boolean {
  return asksIfRealPerson(text) || asksWhoPriced(text) || (RE_AI_WORD.test(text) && RE_AI_TALK.test(text));
}

/**
 * What a reply to who priced a quote says, word for word, by who `quotePricedBy` reads from the
 * version the link shows.
 */
export const WHO_PRICED_SENTENCE: Readonly<Record<QuotePricedBy, string>> = {
  system:
    "Your price was worked out by Handy AI, Handy's assistant, from the job itself: the kind of job and the time and materials it needs.",
  own_price: "That one is our handyman's own price for the job.",
  person: 'Handy AI worked it out from the job, and we checked and approved it.',
};

const latestCustomer = (c: Pick<LeadCase, 'thread'>): string =>
  c.thread.findLast((m) => m.from === 'customer')?.text ?? '';

const somethingWrong = (text: string): boolean =>
  Boolean(statedComplaintMatch(text) || complaintMatch(text) || refundMatch(text));

/**
 * Their messages since our last one ask who or what priced the quote, with nothing of ours gone wrong
 * in them: the whole burst, since one reply answers all of it.
 */
export function whoPricedAsked(c: Pick<LeadCase, 'thread'>): boolean {
  const from = c.thread.findLastIndex((m) => m.from !== 'customer') + 1;
  const text = c.thread
    .slice(from)
    .map((m) => m.text)
    .join('\n');
  return asksWhoPriced(text) && !somethingWrong(text);
}

/**
 * Why what the customer said is ours to answer and not Ben's, or null: their latest message is shock at
 * the price, a haggle or a question about AI, with nothing of ours gone wrong in it. Who priced their
 * quote is judged as the send check judges it (`whoPricedAsked`), so no reply is made to carry the
 * sentence while the question can still be handed over, and a complaint beside it stays Ben's.
 */
export function ownToAnswer(c: Pick<LeadCase, 'thread'>): 'price_shock' | 'ai_question' | null {
  if (whoPricedAsked(c)) return 'ai_question';
  const text = latestCustomer(c);
  if (somethingWrong(text)) return null;
  if (priceShock(text)) return 'price_shock';
  if (!asksWhoPriced(text) && aboutAi(text)) return 'ai_question';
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
