/**
 * Deciding whether an inbound message is an opt-out. No database: the ledger it is recorded on is
 * @handy-os/identity's (`recordOptOut`).
 *
 * Ported unchanged in behaviour from handyservices-app `server/opt-out-detect.ts`. It is
 * deliberately conservative. This is a trades business: "can you stop the leak" and "stop by on
 * Tuesday" are ordinary customer messages, and silencing a live customer because they used the word
 * stop is its own harm.
 */
import type { ConsentScope } from '@handy-os/contracts';

export interface OptOutMatch {
  scope: ConsentScope;
  /** The words that fired. */
  keyword: string;
  rule: 'exact' | 'phrase';
}

/**
 * Politeness wrappers that carry no meaning, stripped so "please stop" and "stop thanks" are read as
 * the bare keyword. 'no' is deliberately not here: stripping it would turn "no more messages" into
 * "more messages" and lose a real opt-out.
 */
const LEADING_NOISE = /^(please|pls|plz|hi|hey|hello|yeah|yes|ok|okay)\s+/;
const TRAILING_NOISE = /\s+(please|pls|plz|thanks|thank you|thankyou|thx|ta|cheers|mate)$/;

/**
 * Whole-message opt-outs: a message that is one of these and nothing else. A bare keyword is only
 * unambiguous when it is the entire message.
 *
 * Not here, on purpose: 'cancel' (in a handyman's inbox it overwhelmingly means cancel my booking)
 * and 'remove' (as likely to be about an old tap). 'no more' alone is absent too: it is the natural
 * answer to "anything else?".
 */
const EXACT_MARKETING = [
  'stop',
  'stopp',
  'stop stop',
  'unsubscribe',
  'unsub',
  'unsubscribe me',
  'optout',
  'opt out',
  'opt me out',
  'end',
  'quit',
  'remove me',
  'take me off',
  'take me off your list',
  'take me off the list',
  'no more messages',
  'no more texts',
  'no more msgs',
  'stop messages',
  'stop messaging',
  'stop messaging me',
  'stop texting',
  'stop texting me',
  'stop text',
  'stop contacting me',
  'stop emails',
  'stop sending messages',
  'stop sending me messages',
  'stop sending me texts',
];

/** Whole-message "leave me alone entirely". Stronger than a plain STOP, so it bars everything. */
const EXACT_ALL = [
  'stop all',
  'stopall',
  'do not contact',
  'do not contact me',
  'dont contact',
  'dont contact me',
  'do not message me',
  'dont message me',
  'do not call me',
  'dont call me again',
  'delete my number',
  'delete my details',
  'delete my data',
  'remove my number',
  'remove my details',
  'lose my number',
  'leave me alone',
  'never contact me',
  'never contact me again',
  'never message me again',
];

/**
 * Phrases that are unambiguous even with a few words round them, consulted only on a short message.
 * Every entry is a full phrase, never a bare verb: 'stop sending' is absent because "can you stop
 * sending someone round on Fridays" is a scheduling request.
 */
const PHRASE_ALL = [
  'do not contact',
  'dont contact me',
  'do not ever contact',
  'never contact me',
  'delete my number',
  'delete my details',
  'remove my number',
  'lose my number',
  'leave me alone',
  'stop all messages',
  'stop all contact',
];

const PHRASE_MARKETING = [
  'unsubscribe',
  'opt out',
  'opt me out',
  'opted out',
  'stop messaging',
  'stop texting',
  'stop contacting',
  'stop sending me messages',
  'stop sending me texts',
  'stop sending me anything',
  'stop sending me these',
  'stop sending these',
  'stop sending any more',
  'stop these messages',
  'stop the messages',
  'stop these texts',
  'stop the texts',
  'no more messages',
  'no more texts',
  'no more marketing',
  'any more of these messages',
  'any more of these texts',
  'any more of these',
  'take me off your list',
  'take me off the list',
  'take me off your mailing list',
  'take me off this list',
  'take me off your database',
  'remove me from your list',
  'remove me from the list',
  'remove me from your database',
  'remove me from your mailing list',
  'remove me from this list',
  'no longer wish to receive',
  'do not wish to receive',
  'dont want any more messages',
  'stop the marketing',
  'stop spamming',
  'stop spamming me',
];

/** An opt-out is a terse instruction: three sentences about a boiler are not one, whatever words are in them. */
const SHORT_CHARS = 90;
const SHORT_WORDS = 14;

/** Lower case, with invisible marks and apostrophes dropped and punctuation and emoji turned to spaces. */
function normaliseForMatch(text: string): string {
  return text
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .toLowerCase()
    .replace(/['‘’`]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Whether an inbound message is an opt-out; null for everything that is not clearly one.
 *
 *   EXACT   the whole message, minus a politeness wrapper, is a stop keyword. The only way a bare
 *           word like "stop" or "end" can match.
 *   PHRASE  a full unambiguous phrase inside a short message. Never a bare verb.
 */
export function detectOptOut(text: string | null | undefined): OptOutMatch | null {
  if (!text) return null;
  let s = normaliseForMatch(text);
  if (!s) return null;

  // "S T O P" is the same instruction typed by someone making a point.
  if (/^(?:[a-z] ){2,}[a-z]$/.test(s)) s = s.replace(/ /g, '');

  for (let i = 0; i < 3; i++) {
    const before = s;
    s = s.replace(LEADING_NOISE, '').replace(TRAILING_NOISE, '').trim();
    if (s === before) break;
  }
  if (!s) return null;

  // The strongest scope first, so "stop all" is `all` and not merely `marketing`.
  if (EXACT_ALL.includes(s)) return { scope: 'all', keyword: s, rule: 'exact' };
  if (EXACT_MARKETING.includes(s)) return { scope: 'marketing', keyword: s, rule: 'exact' };

  if (s.length > SHORT_CHARS || s.split(' ').length > SHORT_WORDS) return null;
  for (const p of PHRASE_ALL) if (s.includes(p)) return { scope: 'all', keyword: p, rule: 'phrase' };
  for (const p of PHRASE_MARKETING)
    if (s.includes(p)) return { scope: 'marketing', keyword: p, rule: 'phrase' };
  return null;
}
