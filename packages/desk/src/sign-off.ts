/**
 * Ben's "Thanks / Ben" (answers 89, 190). His four fixed lines close with it as a paragraph of their
 * own, which goes as they wrote it. A composed reply that closes something carries it on the end of
 * its last bubble instead, on its own two lines, and it counts toward neither the bubble budget nor
 * the ceiling: answer 160 is a budget for what the desk says, and the sign-off is punctuation on it.
 */
export const SIGN_OFF_LINES = 'Thanks\nBen';
export const RE_SIGN_OFF_PARAGRAPH = /^\s*thanks\s*\n\s*ben\s*$/i;
// The sign-off on the last lines of a paragraph with words above it, no blank line between.
const RE_TRAILING_SIGN_OFF = /(\S)[^\S\n]*\n[^\S\n]*thanks[^\S\n]*\n[^\S\n]*ben\s*$/i;

/** The reply's words without a sign-off riding on its last paragraph, and whether it had one. */
export function splitTrailingSignOff(reply: string): { body: string; signedOff: boolean } {
  const text = reply.replace(/\r\n/g, '\n').trimEnd();
  if (!RE_TRAILING_SIGN_OFF.test(text)) return { body: text, signedOff: false };
  return { body: text.replace(RE_TRAILING_SIGN_OFF, '$1'), signedOff: true };
}

// The sign-off as a paragraph of its own after the composer's words: a blank line between them.
const RE_SIGN_OFF_OWN_PARAGRAPH = /(\S)\s*\n[^\S\n]*\n\s*thanks[^\S\n]*\n[^\S\n]*ben\s*$/i;

/**
 * A composed reply's sign-off on the end of its last bubble: one the composer wrote after a blank line
 * is pulled up under the words above it, so it never goes as a bubble of its own. Only the composer's
 * words pass through here; Ben's fixed lines keep their sign-off paragraph as written (answer 89).
 */
export function signOffOnLastBubble(reply: string): string {
  return reply.replace(/\r\n/g, '\n').replace(RE_SIGN_OFF_OWN_PARAGRAPH, `$1\n${SIGN_OFF_LINES}`);
}

/** The email letter's own close, which the email adapter puts under every composed reply. */
export const EMAIL_SIGN_OFF = 'Thanks,\nBen\nHandy Services';
// The letter's "Hi <first name>," greeting, a paragraph of its own at the top.
const RE_EMAIL_GREETING = /^Hi [^\n]*,\n\s*\n/;

/**
 * What the writer wrote in one sent bubble, without the greeting and sign-off wrapped round it: the
 * email letter's greeting and close, and Ben's "Thanks / Ben" on the end of a bubble or as a bubble
 * of its own. What is left is what the writing is measured by (`measureSend`).
 */
export function writtenWords(bubble: string): string {
  let text = bubble.replace(/\r\n/g, '\n').trim();
  if (RE_SIGN_OFF_PARAGRAPH.test(text)) return '';
  if (text.endsWith(EMAIL_SIGN_OFF) && RE_EMAIL_GREETING.test(text))
    text = text.slice(0, -EMAIL_SIGN_OFF.length).replace(RE_EMAIL_GREETING, '').trim();
  return splitTrailingSignOff(text)
    .body.replace(/\n\s*\n\s*thanks\s*\n\s*ben\s*$/i, '')
    .trim();
}
