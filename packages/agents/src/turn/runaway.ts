/**
 * The runaway guard, in place of a daily reply cap (the captain, 26 Oct 2026: "We need to remove
 * this mimit all togther i think? what if the replies are needed?"). A genuine conversation is
 * answered however long it runs; the guard trips only on an automated loop or abuse: a known
 * auto-responder, our own words echoed back, the same message again and again, or a burst of our
 * replies to messages that bring nothing new. Read from the case's own turns, with no model.
 */
import type { CaseFile, Turn } from '@handy-os/desk';

/** The window the loop signals are read over. */
export const RUNAWAY_WINDOW_MS = 10 * 60_000;
/** The same customer message this many times inside the window is a loop, not a conversation. */
export const RUNAWAY_REPEATS = 3;
/** This many of our replies inside the window, to messages that bring nothing new, is a loop. */
export const RUNAWAY_REPLIES_IN_WINDOW = 6;
/** The most different customer messages a burst of our replies may answer and still be a loop. */
export const RUNAWAY_MAX_DISTINCT_IN_BURST = 2;
/** A customer message shorter than this is too plain to count as our words echoed back ("ok", "thanks"). */
export const RUNAWAY_ECHO_MIN_LENGTH = 20;

/** The wording of an automatic reply: an out-of-office, an auto-responder, an unmonitored inbox. */
export const RE_AUTO_RESPONDER =
  /\b(?:auto(?:mated|matic)?[- ]?(?:reply|response|responder|message)|out of (?:the )?office|this is an automated|this (?:message|mailbox|inbox|number) is (?:not monitored|unmonitored)|do not reply to this|i am (?:currently )?(?:away|out of the office) (?:until|from|on))\b/i;

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const evidence = (turn: Turn) =>
  JSON.stringify([plain(turn.body), turn.media.map((media) => media.id).sort()]);

/** Why the guard trips on this turn, or null for a conversation that is simply going on. */
export function runawayIn(file: CaseFile, turn: Turn, now: Date): string | null {
  const latest = plain(turn.body);
  if (RE_AUTO_RESPONDER.test(turn.body)) return 'an automatic reply';
  const since = now.getTime() - RUNAWAY_WINDOW_MS;
  const recent = file.turns.filter((t) => Date.parse(t.at) >= since);
  const ours = file.turns.filter((t) => t.direction === 'outbound');
  if (
    !turn.media.length &&
    latest.length >= RUNAWAY_ECHO_MIN_LENGTH &&
    ours.some((t) => plain(t.body) === latest)
  )
    return 'our own words echoed back';
  const theirs = recent.filter((t) => t.direction === 'inbound' && t.partyId === turn.partyId);
  if (
    (latest || turn.media.length) &&
    theirs.filter((t) => evidence(t) === evidence(turn)).length >= RUNAWAY_REPEATS
  )
    return `the same message ${RUNAWAY_REPEATS} times in ${RUNAWAY_WINDOW_MS / 60_000} minutes`;
  const replies = recent.filter((t) => t.direction === 'outbound').length;
  const distinct = new Set(theirs.map(evidence)).size;
  if (replies >= RUNAWAY_REPLIES_IN_WINDOW && distinct <= RUNAWAY_MAX_DISTINCT_IN_BURST)
    return `${replies} replies in ${RUNAWAY_WINDOW_MS / 60_000} minutes to messages that bring nothing new`;
  return null;
}
