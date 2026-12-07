/**
 * The one rule for whether a person's name is a name. A party nobody has named is stored as
 * `UNNAMED_PARTY`, and a model reading a call or a message sometimes fills a name field with a
 * placeholder ("Unknown", "n/a", "caller"). Neither is a name: nothing greets by it, speaks it or
 * stores it as a name. Every writer of a party's name and every reader that greets by one asks here.
 */

/** What a party's name column holds until the person gives a name. Not a name. */
export const UNNAMED_PARTY = 'Unknown';

/** Placeholders, compared lower case with surrounding punctuation trimmed and spaces collapsed. */
const PLACEHOLDER_NAMES: ReadonlySet<string> = new Set([
  'unknown',
  'unknown name',
  'unknown caller',
  'unknown customer',
  'n/a',
  'na',
  'n.a',
  'none',
  'null',
  'undefined',
  'not given',
  'not provided',
  'not known',
  'not stated',
  'not specified',
  'no name',
  'no name given',
  'name unknown',
  'customer',
  'the customer',
  'caller',
  'the caller',
  'anonymous',
  'anon',
  'tbc',
  'unnamed',
  // The system's own stand-ins for a party with no name to use.
  'withheld number',
  'erased person',
]);

const normalised = (name: string): string =>
  name
    .trim()
    .replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();

/**
 * The person's name, trimmed, or null when there is none to use: empty, a placeholder such as
 * "Unknown" or "n/a" in any case and punctuation, or a phone number.
 */
export function knownName(name: string | null | undefined): string | null {
  const trimmed = (name ?? '').trim().replace(/\s+/g, ' ');
  if (!trimmed) return null;
  const plain = normalised(trimmed);
  if (!plain || PLACEHOLDER_NAMES.has(plain)) return null;
  // A phone number is never a name.
  if (trimmed.startsWith('+') || /^[\d\s()-]+$/.test(trimmed)) return null;
  return trimmed;
}

/** The first name a greeting uses, or null when the person has no name to greet by. */
export function greetingFirstName(name: string | null | undefined): string | null {
  return knownName(name)?.split(' ')[0] ?? null;
}

/** Words that mark a WhatsApp profile name as a business or a label rather than a person. */
const NOT_A_PERSON = new Set([
  // Family labels: a contact saved as "Mum" is not the customer's own name.
  'mum',
  'mummy',
  'mam',
  'mom',
  'mother',
  'dad',
  'daddy',
  'father',
  'nan',
  'nana',
  'nanna',
  'gran',
  'granny',
  'grandad',
  'grandma',
  'grandpa',
  'wife',
  'husband',
  'hubby',
  'hubs',
  'sis',
  'bro',
  'sister',
  'brother',
  'ltd',
  'limited',
  'llp',
  'plc',
  'inc',
  'co',
  'company',
  'services',
  'service',
  'plumbing',
  'plumber',
  'electrical',
  'electrician',
  'builders',
  'building',
  'handyman',
  'repairs',
  'property',
  'properties',
  'lettings',
  'estate',
  'agents',
  'agency',
  'homes',
  'office',
  'home',
  'mobile',
  'phone',
  'me',
  'my',
  'the',
  'and',
  'official',
  'team',
  'shop',
  'store',
  'cleaning',
  'cleaners',
]);

/**
 * A WhatsApp profile name that reads as a person's real first name (the captain, 6 Dec 2026, HAO-651:
 * "use it when it reads as a real first name; ask only otherwise"). One to three words of letters
 * with an apostrophe or hyphen inside; no digits, emoji, business words or initials. A profile name
 * is free text anyone can set, so it is applied only when it passes; anything else leaves the
 * customer unnamed and the desk asks.
 */
export function readsAsRealFirstName(name: string | null | undefined): string | null {
  const known = knownName(name);
  if (!known) return null;
  const words = known.split(' ');
  if (words.length > 3) return null;
  for (const word of words) {
    if (!/^\p{L}[\p{L}'’-]*\p{L}$/u.test(word) || word.length > 24) return null;
    if (NOT_A_PERSON.has(word.toLowerCase())) return null;
  }
  return known;
}
