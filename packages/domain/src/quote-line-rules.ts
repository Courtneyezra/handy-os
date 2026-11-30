/**
 * What a drafted quote line's words settle, whatever the model chose: the category it prices under,
 * whether it is only a TV mount's cable work or bracket, and whether it says we supply a material.
 *
 * These read English written by a model, so each errs towards leaving the model's answer alone: a
 * missed match prices as before, while a wrong one would move a line the customer pays for.
 */

const TV = String.raw`(?:tvs?|telly|tellies|televisions?)`;

/**
 * A line that puts the TV itself up. "TV bracket" and "TV cables" are not the TV, and "mounted" is
 * left out of the verb-first form because "cables behind the mounted TV" mounts nothing.
 */
const MOUNTS_TV = [
  new RegExp(
    String.raw`\b(?:wall[- ]?mount|re-?mount|mount|re-?hang|hang|re-?fit|fit|install|put\s+up|move)(?:s|ting|ing)?\b` +
      String.raw`(?:\s+(?!(?:and|with|then|for|behind|near|under|to)\b)[\w'"”.-]+){0,5}?\s+${TV}\b` +
      String.raw`(?!['’]?s?(?:\s+(?:wall|mount|mounting))*\s+(?:brackets?|cables?|wires?|wiring|leads?|aerials?|sockets?|points?|stands?|units?|cabinets?))`,
    'i',
  ),
  new RegExp(
    String.raw`\b${TV}\s+(?:wall[- ]?)?(?:mount(?:ed|ing)?|hanging|installation)\b(?!\s+brackets?)`,
    'i',
  ),
];

const CABLES_OR_BRACKET = /\b(?:cables?|cabling|wires?|wiring|trunking|brackets?)\b/i;
/** A new point or signal run is separate work, often another trade, and keeps its own line. */
const SEPARATE_RUN =
  /\b(?:sockets?|spurs?|aerials?|satellite|ethernet|network|data\s+cabl\w*|consumer\s+unit)\b/i;

export const mountsTv = (description: string): boolean => MOUNTS_TV.some((re) => re.test(description));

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
    if (!CABLES_OR_BRACKET.test(line.description) || SEPARATE_RUN.test(line.description)) return;
    if (line.category === 'tv_mounting' || new RegExp(String.raw`\b${TV}\b`, 'i').test(line.description))
      extras.set(i, mount);
  });
  return extras;
}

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

const WE_SUPPLY = [
  /\b(?:we|we['’]ll|handy|(?:the\s+)?handyman)(?:\s+will|\s+to)?\s+(?:also\s+)?(?:supply|supplies|supplying|provide|provides|source|sources)\b/i,
  /(?<!\bnot\s)(?<!n['’]t\s)\b(?:supplied|provided|sourced)\s+by\s+(?:us|handy|(?:the|our)\s+handyman)\b/i,
  /(?<!\bnot\s)(?<!n['’]t\s)\bsupply(?:ing)?\s*(?:and|&|\+)\s*(?:fit|install|lay|fix|replace|hang)/i,
  /(?<!\bno\s)\bmaterials\s+(?:are\s+)?(?<!not\s)(?:included|supplied)\b/i,
];

/** Whether the words promise the customer a material from us. Never what a line does not include. */
export const saysWeSupply = (words: readonly string[]): boolean =>
  words.some((text) => WE_SUPPLY.some((re) => re.test(text)));
