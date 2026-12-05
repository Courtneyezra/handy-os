/**
 * What a drafted quote line's words settle, whatever the model chose: the category it prices under,
 * whether it is only a TV mount's cable work or bracket, and whether it says we supply a material.
 *
 * These read English written by a model, so each errs towards leaving the model's answer alone: a
 * missed match prices as before, while a wrong one would move a line the customer pays for.
 */

const TV = String.raw`(?:tvs?|telly|tellies|televisions?)`;

/** A word after the verb that makes the TV only where the work is ("a shelf above the TV"), or ends the phrase. */
const NOT_THE_TV = String.raw`(?:and|with|then|for|behind|near|under|to|above|over|below|beneath|beside|next|around|opposite|by|on|onto|at|from|inside|into)(?![\w'’-])`;
/** What follows "TV" when it only describes another thing ("TV bracket", "the TV room"). */
const TV_DESCRIBES = String.raw`(?:brackets?|cables?|wires?|wiring|leads?|aerials?|sockets?|points?|stands?|units?|cabinets?|shel(?:f|ves|ving)|rooms?|alcoves?|recess(?:es)?|areas?|corners?|height|sound\s?bars?|speakers?|box(?:es)?)`;

/**
 * A line that puts the TV itself up. "TV bracket" and "TV cables" are not the TV, and "mounted" is
 * left out of the verb-first form because "cables behind the mounted TV" mounts nothing.
 */
const MOUNTS_TV = [
  new RegExp(
    String.raw`\b(?:wall[- ]?mount|re-?mount|mount|re-?hang|hang|re-?fit|fit|install|put\s+up|move)(?:s|ting|ing)?\b` +
      String.raw`(?:\s+(?!${NOT_THE_TV})[\w'"”.-]+){0,5}?\s+${TV}\b` +
      String.raw`(?!['’]?s?(?:\s+(?:wall|mount|mounting))*\s+${TV_DESCRIBES}\b)`,
    'i',
  ),
  new RegExp(
    String.raw`\b${TV}\s+(?:wall[- ]?)?(?:mount(?:ed|ing)?|hanging|installation)\b(?!\s+brackets?)`,
    'i',
  ),
];

/** The thing a TV hangs on, called a mount: "TV wall mount", "mounting kit", "wall mount for the TV". */
const MOUNT_THING = String.raw`(?:${TV}\s+(?:wall[- ]?)?mount|(?:wall[- ]?)?mount(?=\s+for\s+(?:(?:the|a|your)\s+)?${TV}\b))s?\b`;
/**
 * Where those words name hardware, as "bracket" does: a mounting kit anywhere, and a mount a line
 * supplies or takes down. Otherwise "TV wall mount" is the work of mounting.
 */
const HARDWARE: ReadonlyArray<[RegExp, string]> = [
  [new RegExp(String.raw`(?:\b${TV}\s+)?(?:\bwall[- ]?)?\bmount(?:ing)?\s+kits?\b`, 'gi'), 'bracket'],
  [
    new RegExp(
      String.raw`(\b(?:supply|supplies|supplying|provide|source|remove|removing|take\s+down)\b` +
        String.raw`(?:\s+[\w'"”.-]+){0,5}?\s+)${MOUNT_THING}`,
      'gi',
    ),
    '$1bracket',
  ],
];
const namingHardware = (description: string): string =>
  HARDWARE.reduce((words, [pattern, as]) => words.replace(pattern, as), description);

const CABLE_WORDS = String.raw`cables?|cabling|wires?|wiring|trunking`;
const CABLES_OR_BRACKET = new RegExp(String.raw`\b(?:${CABLE_WORDS}|brackets?)\b`, 'i');
/** Cable work, or taking something down: time a mount does not already hold. */
const ON_TOP_OF_A_MOUNT = new RegExp(String.raw`\b(?:${CABLE_WORDS}|remov\w*|tak(?:e|es|ing)\s+down)\b`, 'i');
/** A new point or signal run is separate work, often another trade, and keeps its own line. */
const SEPARATE_RUN =
  /\b(?:sockets?|spurs?|aerials?|satellite|ethernet|network|data\s+cabl\w*|consumer\s+unit)\b/i;

export const mountsTv = (description: string): boolean => {
  const words = namingHardware(description);
  return MOUNTS_TV.some((re) => re.test(words));
};

export interface LineWords {
  category: string;
  description: string;
}

/**
 * Which TV mount line each line of cable work or bracket belongs on, by position: the extra's index
 * to the mount's. One visit's mount carries them, so they are never raised to a second minimum.
 * Empty when no line mounts a TV: cable work on its own is the job.
 */
export function tvExtraLines(lines: readonly LineWords[]): Map<number, number> {
  const mount = lines.findIndex((line) => line.category === 'tv_mounting' && mountsTv(line.description));
  const extras = new Map<number, number>();
  if (mount < 0) return extras;
  lines.forEach((line, i) => {
    if (i === mount || mountsTv(line.description)) return;
    if (!CABLES_OR_BRACKET.test(namingHardware(line.description)) || SEPARATE_RUN.test(line.description))
      return;
    if (line.category === 'tv_mounting' || new RegExp(String.raw`\b${TV}\b`, 'i').test(line.description))
      extras.set(i, mount);
  });
  return extras;
}

/**
 * Whether a TV extra's time is charged on top of the mount. Fitting the bracket the TV hangs on is
 * the mount itself, or a plain mount would cost more for being described in two lines.
 */
export const chargedOnTopOfTvMount = (description: string): boolean => ON_TOP_OF_A_MOUNT.test(description);

const BATTERY = /\bbatter(?:y|ies)\b/i;
const BATTERY_DEVICE = /\b(?:alarms?|detectors?|door\s?bells?|sensors?|lights?|lamps?|cameras?)\b/i;
const NOT_WIRED = /\b(?:not|no|non|isn['’]t)[\s-]+(?:mains|hard[\s-]?wired|wired|wiring)\b/gi;
const WIRED = /\b(?:mains|hard[\s-]?wired|wired|wiring|rewire)\b/i;
const FLOORBOARD = /\bfloor\s?boards?\b/i;

/** The categories that say the model found no trade for a line. */
const NO_TRADE = new Set(['general_fixing', 'other']);

/**
 * The category a line prices under. `description` names the work; `detail` is what else is said
 * about it (the intake's detail, the line's assumptions), read only for how a device is powered.
 */
export function lineCategory<C extends string>(
  chosen: C,
  description: string,
  detail: readonly string[] = [],
): C | 'tv_mounting' | 'general_fixing' | 'carpentry' {
  if (mountsTv(description) && (NO_TRADE.has(chosen) || chosen === 'electrical_minor')) return 'tv_mounting';
  const said = [description, ...detail].join('. ').replace(NOT_WIRED, ' ');
  if (
    chosen === 'electrical_minor' &&
    BATTERY.test(said) &&
    BATTERY_DEVICE.test(description) &&
    !WIRED.test(said)
  )
    return 'general_fixing';
  if (FLOORBOARD.test(description) && NO_TRADE.has(chosen)) return 'carpentry';
  return chosen;
}

/**
 * What we provide that is no material, where it ends its phrase: "a clean finish" is none, "a matt
 * finish paint" is one.
 */
const NOT_MATERIAL =
  String.raw`(?:guarantee|warranty|finish|quote|quotation|estimate|service|invoice|receipt|certificate|report|photos?|updates?|advice)s?` +
  String.raw`(?=\s*(?:[.,;:!?)]|$)|\s+(?:on|for|with|to|of|and|as|at|in|when|after|before|upon|so|that|is|are|will)\b)`;

const WE_SUPPLY = [
  new RegExp(
    String.raw`\b(?:we|we['’]ll|handy|(?:the\s+)?handyman)(?:\s+will|\s+to)?\s+(?:also\s+)?(?:supply|supplies|supplying|provide|provides|source|sources)\b` +
      String.raw`(?!(?:\s+(?!and\b)[\w'’-]+){0,4}?\s+${NOT_MATERIAL})`,
    'i',
  ),
  new RegExp(
    String.raw`(?<!\bnot\s)(?<!n['’]t\s)(?<!\b(?:guarantee|warranty|quote|estimate|service|finish)\s+(?:(?:is|are|will\s+be)\s+)?)` +
      String.raw`\b(?:supplied|provided|sourced)\s+by\s+(?:us|handy|(?:the|our)\s+handyman)\b`,
    'i',
  ),
  /(?<!\bnot\s)(?<!n['’]t\s)(?<!\b(?:customer|client|you)\s+(?:(?:will|to|can|should)\s+)?)\bsupply(?:ing)?\s*(?:and|&|\+)\s*(?:fit|install|lay|fix|replace|hang)/i,
  // "Supplied by" anyone but us (the customer, the client, you) promises nothing of ours.
  /(?<!\bno\s)\bmaterials\s+(?:are\s+)?(?<!not\s)(?:included|supplied)\b(?!\s+by\s+(?!(?:us|handy|(?:the|our)\s+handyman)\b))/i,
];

/** Whether the words promise the customer a material from us. Never what a line does not include. */
export const saysWeSupply = (words: readonly string[]): boolean =>
  words.some((text) => WE_SUPPLY.some((re) => re.test(text)));

const HANDYMAN_SUPPLIES: readonly RegExp[] = [
  /\bI(?:['’](?:ll|d|m)| will| would| am| can| shall)?(?:\s+(?:just|also|be|need to|have to|going to|got to))*\s+(?:supply(?:ing)?|bring(?:ing)?|provid(?:e|ing)|buy(?:ing)?|order(?:ing)?|sourc(?:e|ing))\b/i,
  /\bI(?:['’](?:ll|d)| will| would)?\s+(?:need|have)\s+to\s+(?:get|pick up)\b/i,
  /\bI(?:['’]ve got| have got| have|['’]ve)\s+(?:an?|one|some|the|two|three|four|\d+)\b[^.?!]{0,40}?\bon the van\b/i,
];
const SOMEONE_ELSE_SUPPLIES: readonly RegExp[] = [
  /\b(?:customer|client|tenant|landlord|owner|they|she|he)(?:['’](?:s|ve|re|d|ll))?(?:\s+(?:has|have|had|is|are|was|were|will|would|already|just|also|be|been|going to))*\s+(?:got\s+(?:the|an?|it|them|their|his|her|one|some|two|three|four|\d+)|bought|buy(?:ing|s)?|suppl(?:y|ying|ies|ied)|provid(?:e|es|ed|ing)|order(?:ed|ing|s)?|sourc(?:e|ed|es|ing)|brought|bring(?:ing|s)?|picked up)\b/i,
  /\b(?:customer|client)[- ]supplied\b/i,
  /\b(?:supplied|bought|provided)\s+by\s+(?:the\s+)?(?:customer|client|tenant|landlord|owner|them)\b/i,
  /\btheir own\b/i,
];

/**
 * True when a handyman's own words say he supplies something and nowhere that anyone else does, so
 * no part of that work is the customer's. Where both are said, which part is whose is not read here.
 */
export const onlyHandymanSupplies = (words: string): boolean =>
  HANDYMAN_SUPPLIES.some((pattern) => pattern.test(words)) &&
  !SOMEONE_ELSE_SUPPLIES.some((pattern) => pattern.test(words));

const SAYS_CUSTOMER_SUPPLIES =
  /\b(?:customer|client)(?:['’]s)?\s+(?:is\s+|will\s+|has\s+|to\s+)?(?:suppl(?:y|ies|ying|ied)|provid(?:e|es|ing|ed)|bought|buy(?:s|ing)?)\b|\b(?:customer|client)[- ]supplied\b|\b(?:supplied|bought|provided)\s+by\s+(?:the\s+)?(?:customer|client)\b/i;

/** True when a quote's wording says the customer supplies something. */
export const saysCustomerSupplies = (words: string): boolean => SAYS_CUSTOMER_SUPPLIES.test(words);
