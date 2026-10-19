/** What a failed reading named: the hint that a person should look (answer 212; `Route.fallbackNamed`). */
import { EXCEPTIONS, type Belts, type Exception } from '@handy-os/desk';
import { EXCEPTION_GRAVITY, isBeltName } from '../types';

/**
 * The exceptions a failed reading's raw output named, read as a hint alone (`Route.fallbackNamed`).
 * Gravest first, like every other exception list the desk keeps.
 *
 * Each name is read only where it stands as a value of its own (`"trust_doubt"`), which is how an
 * exception name written where an intent belongs appears in the output; a customer's own words carrying
 * "money" or "refund" inside a longer string name nothing. Nothing else is taken from the text: no
 * words of anybody's are read out of it, stored or spoken.
 *
 * What a belt re-read in code needs no hint: `regulated` is left out when R1 matched the turn's words,
 * `money` when R2 did, and a complaint, a refund, a trust doubt, anger or stress when its R13 belt
 * did. Whatever the belt then did with it - a card and a stop for Ben, the money
 * handed to Quoting on a live quote or to Service on a known customer's invoice - was decided in code
 * from the turn itself, not from the failed reading (answer 212 names the belts as the reason those
 * two survive a failed reading), so a card from the hint would only duplicate one or stand in the way
 * of a lane that answers from a row.
 *
 * That one rule also covers answer 215, "No card - the page is enough", rather than dropping it: on a
 * failed reading the model's own exception is null, so R2's money words are exactly the belt's, and
 * a price asked before any quote exists (answer 164) is only ever stood down where the belt matched.
 * The reply is correct there by rule rather than by reading - the price comes with the quote, no
 * figure and no timeframe - so answer 164 governs the content and answer 170's page governs the
 * failure, with no card between them. The money the hint still carries is the valuable case: the
 * failed output named money and the belt did not match, so nothing in code read it.
 */
export function namedInFailedReading(raw: string | null | undefined, belts: Readonly<Belts>): Exception[] {
  if (!raw) return [];
  return EXCEPTIONS.filter((e) => !(isBeltName(e) && belts[e]) && raw.includes(`"${e}"`)).sort(
    (a, b) => EXCEPTION_GRAVITY[a] - EXCEPTION_GRAVITY[b],
  );
}
