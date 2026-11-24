/**
 * Test support for "nothing is said before a phone rings" (the founder, 23 Nov 2026): no dial a test
 * makes speaks on the leg already open before it dials, unless the test has set a recording notice.
 * A test file collects its dials by wrapping `dialTwiml` and hands each to this after every test.
 */

/** What a dial says before it rings the other party, or null when it says nothing. */
export function saidBeforeRinging(twiml: string): string | null {
  if (!twiml.includes('<Dial')) return null;
  const [before] = twiml.split('<Dial');
  const said = [...(before ?? '').matchAll(/<Say[^>]*>([^<]*)<\/Say>/g)].map((match) => match[1]);
  return said.length ? said.join(' ') : null;
}
