/**
 * Reply style: how the lead agent's words follow the customer's own (HAO-611 piece 9).
 *
 * Detail and tone come from the customer picture's directives; formality and length are read here,
 * from the customer's own messages only. A reading changes how a reply is worded, never what it
 * says: every scope fact, term and figure, ruling 160's length caps, ruling 264's emoji and ruling
 * 269's "we" stand above it, and no example exchange is given (ruling 161).
 *
 * The reading is the desk's, not the customer's: `namesReading` refuses a reply that tells them
 * what was read.
 *
 * Pure: words in, a reading or a refusal reason out.
 */

export type Formality = 'casual' | 'neutral' | 'formal';
export type Length = 'terse' | 'ordinary' | 'full';

interface StyleThread {
  from: string;
  text: string;
}

/** Messages that tell less than this read neutral: one "ok" says nothing about how they write. */
const MIN_WORDS_TO_READ = 8;

const FORMAL_MARKERS =
  /\b(?:dear|good (?:morning|afternoon|evening)|kind regards|best regards|yours (?:sincerely|faithfully)|i would (?:like|be grateful|appreciate)|i am writing|please (?:could|would|advise|find)|grateful|enquire|enquiry|regarding|further to|at your earliest convenience|i should be)\b/i;
const CASUAL_MARKERS =
  /\b(?:hey|hiya|yo|mate|cheers|thx|thanks?x|pls|plz|lol|ta|gonna|wanna|gotta|ya|u|ur|dunno|ish|asap pls)\b|!{2,}|[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/iu;
const CONTRACTION = /\b[a-z]+'(?:t|s|re|ll|ve|d|m)\b/i;

const customerWords = (thread: readonly StyleThread[]): string[] =>
  thread
    .filter((m) => m.from === 'customer')
    .map((m) => m.text.trim())
    .filter(Boolean);

const countWords = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/**
 * Formality from what the customer wrote. Formal needs a formal marker and no casual one; casual
 * needs a casual marker, or several lower-case-only, contraction-heavy messages. Anything between,
 * or too little to judge, is neutral.
 */
export function formalityOf(thread: readonly StyleThread[]): Formality {
  const said = customerWords(thread);
  if (said.reduce((n, t) => n + countWords(t), 0) < MIN_WORDS_TO_READ) return 'neutral';
  const joined = said.join('\n');
  const formal = FORMAL_MARKERS.test(joined);
  const casual = CASUAL_MARKERS.test(joined);
  if (formal && !casual) return 'formal';
  if (casual && !formal) return 'casual';
  if (formal && casual) return 'neutral';
  const lowerOnly = said.every((t) => t === t.toLowerCase());
  const contractions = said.filter((t) => CONTRACTION.test(t)).length;
  return lowerOnly && said.length >= 2 && contractions >= 2 ? 'casual' : 'neutral';
}

/** How much the customer writes a message: the average over what they have sent. */
export function lengthOf(thread: readonly StyleThread[]): Length {
  const said = customerWords(thread);
  if (said.length === 0) return 'ordinary';
  const average = said.reduce((n, t) => n + countWords(t), 0) / said.length;
  return average < 6 ? 'terse' : average > 30 ? 'full' : 'ordinary';
}

const DETAIL_RULES = {
  concise:
    'Detail concise: one fact or one question per bubble, the answer first, no background and no second reason; leave out anything they can ask for.',
  standard: 'Detail standard: the answer, then at most one line of why it matters; no more.',
  detailed:
    'Detail detailed: give the reason beside the answer and say what happens next, still inside the length caps; a second bubble may carry it.',
} as const;

const TONE_RULES = {
  plain: 'Tone plain: friendly and direct, as a local tradesman speaks.',
  reassuring:
    'Tone reassuring: say first that the worry is understood, then what is covered, in calm words; promise nothing the knowledge base does not say.',
} as const;

const FORMALITY_RULES = {
  casual:
    'Formality casual: relaxed wording, contractions and short sentences, matching theirs; the greeting is as light as theirs.',
  neutral: 'Formality neutral: our usual plain warmth.',
  formal:
    'Formality formal: full sentences and no slang or contractions where they use none; greet them as they greet us; no emoji.',
} as const;

const LENGTH_RULES = {
  terse:
    'Length: they write short; answer in a short bubble, never longer than theirs by more than a sentence.',
  ordinary: 'Length: about the size of their messages.',
  full: 'Length: they write at length; answer fully but inside the caps, never padded.',
} as const;

/**
 * The style rules for one customer, as a prompt block. Every rule is bounded by the house rules it
 * sits under, which the block says last so it is what the model reads last.
 */
export function replyStyleLine(
  detail: 'concise' | 'standard' | 'detailed',
  tone: 'plain' | 'reassuring',
  thread: readonly StyleThread[],
): string {
  return [
    'Reply style, from what the customer volunteered and how they write. Match their length, detail and formality; it changes words, never facts.',
    DETAIL_RULES[detail],
    TONE_RULES[tone],
    FORMALITY_RULES[formalityOf(thread)],
    LENGTH_RULES[lengthOf(thread)],
    'The house rules win over every line above: we speak as "we", emoji only as the emoji rule allows, the length caps stand, a figure is never changed, and no style reading is ever mentioned to the customer.',
  ].join('\n');
}

/**
 * Words that tell a customer how they were read. A reply about the job may say short, brief or
 * formal; it may not say what the desk made of them.
 */
const RE_NAMES_READING = [
  /\b(?:you(?:'re| are| seem| sound| come across| appear| write| prefer| like)(?: to)?(?: be)?(?: very| quite| rather| a bit| more)? (?:formal|informal|casual|brief|concise|terse|detailed|to the point|a (?:short|brief|detailed|formal|casual) (?:person|writer))\b)/i,
  /\b(?:i(?:'ll| will|'ve| have)?|we(?:'ll| will|'ve| have)?) (?:keep|kept|match|matched|mirror|mirrored|noted|read|picked up|gone with)\b[^.!?\n]{0,40}\b(?:your (?:tone|style|formality|preference|length|writing)|how you write|the way you write|as you prefer|you prefer)\b/i,
  /\b(?:your|the) (?:writing |reply |communication |messaging )?(?:style|formality|tone of voice) (?:suggests|tells|shows|is)\b/i,
  /\b(?:based on|from) (?:how|the way|your) (?:you write|you've written|writing|messages)\b/i,
];

export function namesReading(text: string): string | null {
  for (const re of RE_NAMES_READING) {
    const hit = re.exec(text);
    if (hit) return hit[0];
  }
  return null;
}
