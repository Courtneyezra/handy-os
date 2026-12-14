/**
 * Reply style: how the lead agent's words follow the customer's own (HAO-611 piece 9).
 *
 * Detail and tone come from the customer picture's directives; formality is read by the extraction
 * pass (`extract.ts`, step 5), and length is counted here, from the customer's own messages only. A reading changes how a reply is worded, never what it
 * says: every scope fact, term and figure, ruling 160's length caps, ruling 264's emoji and ruling
 * 269's "we" stand above it, and no example exchange is given (ruling 161).
 *
 * The reading is the desk's, not the customer's: `namesReading` refuses a reply that tells them
 * what was read.
 *
 * Pure: words in, a length or a refusal reason out.
 */

export type Formality = 'casual' | 'neutral' | 'formal';
export type Length = 'terse' | 'ordinary' | 'full';

interface StyleThread {
  from: string;
  text: string;
}

const customerWords = (thread: readonly StyleThread[]): string[] =>
  thread
    .filter((m) => m.from === 'customer')
    .map((m) => m.text.trim())
    .filter(Boolean);

const countWords = (text: string): number => text.split(/\s+/).filter(Boolean).length;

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
    'Tone reassuring: when they raise a worry, acknowledge it once in calm words, then say what is covered; never on a shock at the price, where the price-shock rule applies instead; promise nothing the knowledge base does not say.',
} as const;

const FORMALITY_RULES = {
  casual:
    'Formality casual: relaxed wording, short sentences and contractions; never copy their slang, lower case or spelling.',
  neutral: 'Formality neutral: our usual plain warmth.',
  formal:
    'Formality formal: fuller sentences and fewer contractions; a greeting in their register, still once per conversation; no emoji.',
} as const;

const LENGTH_RULES = {
  terse:
    'Length: they write short; answer in a short bubble, never longer than theirs by more than a sentence.',
  ordinary: 'Length: about the size of their messages.',
  full: 'Length: they write at length; answer fully but inside the caps, never padded.',
} as const;

/** The length line of the standard version: ordinary, whatever the customer's own messages are like. */
const STANDARD_LENGTH = 'Length: our usual size, a short paragraph at most.';

/**
 * The style rules for one customer, as a prompt block. Every rule is bounded by the house rules it
 * sits under, which the block says last so it is what the model reads last.
 */
export function replyStyleLine(
  detail: 'concise' | 'standard' | 'detailed',
  tone: 'plain' | 'reassuring',
  thread: readonly StyleThread[],
  readFormality: Formality = 'neutral',
  standard = false,
): string {
  // The standard version of the tailoring test never refers to how the customer writes: the header
  // and length line set our own usual voice, so the control group is not told to mirror anyone.
  const formality = standard ? 'neutral' : readFormality;
  const length = standard ? STANDARD_LENGTH : LENGTH_RULES[lengthOf(thread)];
  return [
    standard
      ? 'Reply style, in our usual voice. It changes words, never facts.'
      : 'Reply style, from what the customer volunteered and how they write. Match their length, detail and formality; it changes words, never facts.',
    DETAIL_RULES[detail],
    TONE_RULES[tone],
    FORMALITY_RULES[formality],
    length,
    'The house rules win over every line above: we speak as "we", we greet once per conversation, never say "we understand", emoji only as the emoji rule allows, the length caps stand, a figure is never changed, and no style reading is ever mentioned to the customer.',
  ].join('\n');
}

/**
 * Words that tell a customer how they were read. A reply about the job may say short, brief or
 * formal; it may not say what the desk made of them.
 */
const RE_NAMES_READING = [
  /\byou(?:['’]re| are| seem| sound| come across as)(?: very| quite| rather| a bit)? (?:formal|informal|casual|brief|concise|terse|to the point)\b/i,
  /\b(?:keep|kept|match|matched|mirror|mirrored)\b[^.!?\n]{0,40}\b(?:your (?:tone|formality|writing style)|how you write|the way you write)\b/i,
  /\byour (?:writing |messaging |communication )?(?:style|formality|tone) (?:suggests|tells us|shows)\b/i,
  /\b(?:based on|from) (?:how|the way) you(?: write| wrote|['’]ve written)\b/i,
  /\b(?:keep|kept|keeping) (?:it|replies|messages|things|this)\b[^.!?\n]{0,20}\b(?:short|brief|concise)\b[^.!?\n]{0,30}\bas you(?:['’]d)? (?:prefer|like)\b/i,
];

export function namesReading(text: string): string | null {
  for (const re of RE_NAMES_READING) {
    const hit = re.exec(text);
    if (hit) return hit[0];
  }
  return null;
}
