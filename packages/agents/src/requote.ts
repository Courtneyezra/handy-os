/**
 * HAO-846 (the captain): a change that itself asks what the added work would cost is priced at once
 * (`Route.scopeAmendment.askedPrice`), or that outright asks for it (`asksOutright`, the captain, 17 Dec 2026, on a price Handy
 * set, never a what-if or a mixed message), with no question first; Ben is flagged, nothing is held. The
 * confirm-first rule below stays for a change that neither asks for a price nor asks outright. The desk's question is
 * never counted against the question budget, and a pending question waits for her yes or no (or
 * two days, `pendingExpired`) rather than being dropped by her next message.
 *
 * CONFIRM BEFORE RE-PRICING (the founder, 26 Nov 2026). A customer who has her quote and asks about
 * a change to its work ("What if I just stick with the floor for now, how much will that be") is
 * answered, and asked once, in one line, whether to update her quote ("Just the floor then? Shall we
 * update your quote?"). The quote is re-priced only on her yes to that question, and the updated
 * quote is then the one message she gets. Nothing is held or frozen while the question waits, and a
 * change that moves nothing (she supplies a part she already supplied, a note) is told as standing,
 * never re-issued.
 *
 * The desk records the turn it asked about (`CaseFile.requoteAskedTurnId`) and the work that change
 * added or took off (`CaseFile.requoteChange`). The question waits for her yes or no (`pendingSettled`)
 * or two days (`pendingExpired`): a yes to that pending change re-prices, a no or the two days let it
 * go, and a message about something else leaves it open and is answered without asking again. A yes is read by the router against the pending change
 * (`Route.requoteAnswer`), so "That would be great thanks" counts and "Shall we add the mirror to
 * your quote?" is a question the desk asked. A plain yes to a reply that asks to update the quote
 * still counts when the reading failed.
 */
import type { CaseFile, Turn } from '@handy-os/desk';

/** The desk's one-line question: shall we update your quote? */
export const RE_REQUOTE_ASK =
  /\b(?:shall|should|can|do you want|would you like)\s+(?:we|us|me)?\s*(?:to\s+)?(?:(?:update|change|redo|re-?price|amend)\s+(?:your|the)\s+quote|(?:add|include)\b[^?.!]{0,60}\b(?:to|in(?:to)?|on)\s+(?:your|the)\s+quote)\b|\bupdate (?:your|the) quote(?: for (?:you|that))?\s*\?/i;

const RE_YES =
  /^(?:yes|yeah|yea|yep|yup|yh|aye|ok(?:ay)?|sure|please(?: do)?|go (?:on|ahead)|do it|sounds good|perfect|lovely|great|brilliant|that'?s (?:fine|great|perfect|right|lovely)|correct)\b/i;
const RE_NOT = /^(?:no|nope|nah|not)\b|\b(?:don['’]?t|do not|leave it|hold off|not yet|not now)\b/i;

/** Her message says yes to updating her quote, and nothing against it. */
export function requoteConfirmedBy(body: string): boolean {
  const said = body.trim();
  return RE_YES.test(said) && !RE_NOT.test(said);
}

/** The desk's last words to the customer before this turn, or null. */
export function lastDeskWords(file: Pick<CaseFile, 'turns'>, turn: Pick<Turn, 'id'>): string | null {
  const at = file.turns.findIndex((t) => t.id === turn.id);
  const before = at < 0 ? file.turns : file.turns.slice(0, at);
  return before.findLast((t) => t.direction === 'outbound')?.body ?? null;
}

/**
 * A change waits on her answer to the desk's question about it. For a change that adds work the recorded
 * pending change is the ask: its reply is told to ask, so the desk's wording is not matched. A change that
 * adds nothing was told as standing unless the desk's last words asked, so "Great, thanks" never re-prices.
 */
export function askedToUpdate(
  file: Pick<CaseFile, 'turns' | 'requoteAskedTurnId' | 'requoteChange'>,
  turn: Pick<Turn, 'id'>,
): boolean {
  if (!file.requoteAskedTurnId || file.requoteAskedTurnId === turn.id) return false;
  if (file.requoteChange?.added.length) return true;
  const asked = lastDeskWords(file, turn);
  return !!asked && RE_REQUOTE_ASK.test(asked);
}

/** No customer message came between the one the desk asked about and this one: this is the reply to the ask. */
function answeredRightAfterAsk(
  file: Pick<CaseFile, 'turns' | 'requoteAskedTurnId'>,
  turn: Pick<Turn, 'id'>,
): boolean {
  const from = file.turns.findIndex((t) => t.id === file.requoteAskedTurnId);
  const to = file.turns.findIndex((t) => t.id === turn.id);
  if (from < 0 || to < 0) return true;
  return !file.turns.slice(from + 1, to).some((t) => t.direction === 'inbound');
}

/**
 * Whether this turn is her yes to the desk's question about the change it asked her to confirm: the
 * question was asked on the turn after the change, and she has said yes to it. The router's reading
 * of her answer counts only where the desk's last words asked.
 */
export function confirmsRequote(
  file: Pick<CaseFile, 'turns' | 'requoteAskedTurnId' | 'requoteChange'>,
  turn: Turn,
  answer?: 'yes' | 'no',
): boolean {
  if (!askedToUpdate(file, turn)) return false;
  if (answer) return answer === 'yes';
  // The question now waits for two days, so a bare "Ok thanks" a day later, to something else, is no yes:
  // the word pattern reads only her reply right after the ask (the router's reading covers the rest).
  return answeredRightAfterAsk(file, turn) && requoteConfirmedBy(turn.body);
}

/** How long a pending "shall we update your quote?" waits for her yes or no. */
export const PENDING_UPDATE_DAYS = 2;

/**
 * The work a router reading says the customer asked to have priced, or outright asked to have added
 * (the captain, 17 Dec 2026; a what-if is not outright), to be re-priced at once; null
 * where it only mentions or describes the work, or names none (the "shall we update?" path then asks).
 */
export function pricesAtOnce(
  read: { added?: string[]; askedPrice?: boolean; asksOutright?: boolean } | undefined,
): string[] | null {
  return (read?.askedPrice || read?.asksOutright) && read.added?.length ? read.added : null;
}

/**
 * Whether the pending "shall we update?" is over on this turn: she answered it (the router read a
 * yes or a no, or her yes confirmed it), or it is two days old. Any other message leaves it waiting.
 */
export function pendingSettled(
  file: Pick<CaseFile, 'turns' | 'requoteAskedTurnId'>,
  turn: Pick<Turn, 'id' | 'at'>,
  answer: 'yes' | 'no' | undefined,
  confirmed: boolean,
  now: Date,
): boolean {
  if (!file.requoteAskedTurnId || file.requoteAskedTurnId === turn.id) return false;
  return !!answer || confirmed || pendingExpired(file, turn, now);
}

/** The question was asked more than two days before this turn: it no longer waits for an answer. */
export function pendingExpired(
  file: Pick<CaseFile, 'turns' | 'requoteAskedTurnId'>,
  turn: Pick<Turn, 'at'>,
  now: Date,
): boolean {
  const asked = file.turns.find((t) => t.id === file.requoteAskedTurnId);
  const from = Date.parse(asked?.at ?? '');
  const to = Date.parse(turn.at) || now.getTime();
  return Number.isFinite(from) && to - from > PENDING_UPDATE_DAYS * 24 * 3_600_000;
}
