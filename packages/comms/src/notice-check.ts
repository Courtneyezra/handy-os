/**
 * Test support for WORK-PACKAGES.md WP2's done-when "the recording notice is present in every bridged
 * call test": every recorded dial a test makes says something on the leg already open before the
 * dial (the notice, with Ben's or a handyman's whisper beside it) and fetches the notice, the
 * screen that ends in it, or the office's direct answer that says it, on the dialled leg before the
 * two are joined. A test file collects its
 * dials by wrapping `dialTwiml` and hands each to this after every test.
 */
const RECORDED = /record="record-from-answer-dual"/;

/** Why a recorded dial does not carry the notice on both legs, or null when it does or is not recorded. */
export function missingNotice(twiml: string): string | null {
  if (!RECORDED.test(twiml)) return null;
  const [before] = twiml.split('<Dial');
  if (!/<Say[^>]*>[^<]+<\/Say>/.test(before ?? '')) return 'the leg already on hears nothing before the dial';
  if (!/<(?:Number|Sip) url="[^"]*\/(?:notice|whisper|direct)"/.test(twiml))
    return 'the dialled leg is joined without the notice or the screen that says it';
  return null;
}
