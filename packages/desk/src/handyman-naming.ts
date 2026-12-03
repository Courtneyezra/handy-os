/**
 * Who may be named to the customer as doing the job (ruling 276, and its clarification: "The
 * customer hears the handyman's name when he takes the job"). Once a handyman holds the job, by his
 * own acceptance, a payment booking him or Ben placing him, the customer may be told his first name;
 * before that, nobody is named. An open offer is not an acceptance: a reply saying "it's been offered
 * to Dave, who'll be the one doing it" names a man who may yet say no, and the next one offered would
 * then be a stranger to her.
 *
 * Deterministic code, no model, read over the whole reply: a reply naming any of the business's
 * handymen other than the one who holds this job is refused, and the desk holds it for Ben with the
 * reason below; nothing is sent. That handyman's own first name passes. The customer's own first name
 * never counts as a handyman's (she may share it), and a handyman's name that is also an everyday
 * word ("Will", "Mark") is not read at the start of a sentence, where the word is capitalised anyway
 * ("Will you send a photo?").
 */
import { firstNameOf } from './render';

/** The business's handymen as the guard reads them, and who, if anyone, has this job. */
export interface HandymanRoster {
  /** Every handyman's name as the business holds it (display names). */
  names: readonly string[];
  /** The full name of the handyman who holds this job, however he came to; null while none does. */
  accepted: string | null;
  /** The customer's own name: never read as a handyman's, since she may share his first name. */
  customer?: string | null;
}

/** First names that are everyday words too: read as a name only away from a sentence's start. */
const EVERYDAY = new Set([
  'art',
  'bill',
  'chase',
  'cliff',
  'dawn',
  'drew',
  'faith',
  'frank',
  'grace',
  'grant',
  'guy',
  'hope',
  'jack',
  'joy',
  'mark',
  'max',
  'may',
  'miles',
  'pat',
  'ray',
  'rich',
  'rob',
  'rose',
  'sue',
  'will',
]);

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether the word at `index` of `text` begins a sentence (or the text, or a line). */
function atSentenceStart(text: string, index: number): boolean {
  const before = text.slice(0, index).replace(/[ \t]+$/, '');
  return before === '' || /[.!?:\n]["'”’)]*$/.test(before);
}

/**
 * The first handyman's name the reply gives that is not the accepted handyman's, or null when it
 * names nobody it should not.
 */
export function unacceptedHandymanNamed(text: string, roster: HandymanRoster): string | null {
  const allowed = new Set(
    [firstNameOf(roster.accepted), firstNameOf(roster.customer)]
      .filter((name): name is string => !!name)
      .map((name) => name.toLowerCase()),
  );
  const words = new Set<string>();
  for (const name of roster.names) {
    const first = firstNameOf(name);
    // A one-letter "name" is an initial, not something a reply would be refused for.
    if (first && first.length > 1 && !allowed.has(first.toLowerCase())) words.add(first);
  }
  for (const word of words) {
    // Case-sensitive and whole-word: "Dave", "Dave's", never "dave" inside another word.
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escape(word)}(?![\\p{L}\\p{N}])`, 'gu');
    for (const match of text.matchAll(re)) {
      if (EVERYDAY.has(word.toLowerCase()) && atSentenceStart(text, match.index)) continue;
      return word;
    }
  }
  return null;
}

/** The hold's reason, as Ben reads it on his card: who was named, and what did not go. */
export function unacceptedHandymanHold(
  named: string,
  roster: HandymanRoster,
  unsent = 'nothing was sent',
): string {
  const accepted = firstNameOf(roster.accepted);
  return accepted
    ? `the reply named ${named} as a handyman, but ${accepted} is the one who accepted this job (ruling 276); ${unsent}`
    : `the reply named ${named} as a handyman before any handyman accepted this job: an open offer is not an acceptance (ruling 276); ${unsent}`;
}
