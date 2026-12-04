/**
 * The send keys a quote version's link can go out under, through the one gate.
 *
 * Each try sends session text, then the approved template where the WhatsApp window is shut, then
 * email; a number WhatsApp refused, or a customer who texts, has a text in WhatsApp's place. The first
 * try is keyed `quote.link:<versionId>`; a retry of a link that did not go takes the next numbered
 * slot, `quote.link:<versionId>:retry<n>` (`slotKey` in @handy-os/comms), because the
 * gate answers a used key from its record. Whatever reads whether a link went reads all of these.
 */

/** How many keyed tries a quote link can take: the first, then its queued retries. */
export const QUOTE_LINK_SLOTS = 4;

/** How many it can take where a person asks for it again: each refused press uses one up. */
export const QUOTE_LINK_PRESSED_SLOTS = 12;

/** What follows `quote.link:<versionId>` in each key, in the order they are tried. */
export const QUOTE_LINK_KEY_SUFFIXES: readonly string[] = Array.from(
  { length: QUOTE_LINK_PRESSED_SLOTS },
  (_, slot) => {
    const retry = slot === 0 ? '' : `:retry${slot}`;
    return [retry, `${retry}:template`, `${retry}:sms`, `${retry}:email`];
  },
).flat();

/** Every key a version's link can have gone under. */
export const quoteLinkSendKeys = (versionId: string): string[] =>
  QUOTE_LINK_KEY_SUFFIXES.map((suffix) => `quote.link:${versionId}${suffix}`);
