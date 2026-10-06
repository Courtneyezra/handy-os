/**
 * The SMS render: one message of at most two segments, counted by encoding.
 *
 * Lifted from handyservices-app `server/comms-v2/channels/adapters.test.ts`, the outbound half of
 * its SMS cases. The inbound half (Twilio's webhook shape) is the channel layer's.
 */
import { describe, expect, it } from 'vitest';
import {
  GSM7_MULTI,
  GSM7_SINGLE,
  UCS2_MULTI,
  UCS2_SINGLE,
  nonGsmChars,
  normaliseForSms,
  renderSms,
  smsCost,
  smsSegmentCount,
} from './sms';

describe('the SMS render', () => {
  it('counts segments by encoding and refuses a reply over two, after normalising typographic punctuation', () => {
    expect(smsSegmentCount('Hi Sam.')).toBe(1);
    expect(smsSegmentCount('a'.repeat(160))).toBe(1);
    expect(smsSegmentCount('a'.repeat(161))).toBe(2);
    expect(smsSegmentCount('a'.repeat(306))).toBe(2);
    expect(smsSegmentCount('a'.repeat(307))).toBe(3);
    expect(smsSegmentCount('€'.repeat(80))).toBe(1);
    expect(smsSegmentCount('€'.repeat(81))).toBe(2);
    expect(smsSegmentCount('😀' + 'a'.repeat(69))).toBe(2);
    expect(smsSegmentCount('a'.repeat(152) + '€' + 'a'.repeat(152))).toBe(3);
    expect(smsSegmentCount('ж'.repeat(66) + '😀' + 'ж'.repeat(66))).toBe(3);
    expect(renderSms('a'.repeat(152) + '€' + 'a'.repeat(152), { asTyped: true }).ok).toBe(false);
    expect(normaliseForSms('It’s “fine” — ok…')).toBe('It\'s "fine" - ok...');
    const one = renderSms(
      'Hi Sam, a leaking tap.\n\nWhereabouts are you?\n\nHappy to give you a quick call.',
    );
    expect(one.ok).toBe(true);
    expect(one.bubbles).toEqual([
      { text: 'Hi Sam, a leaking tap.\nWhereabouts are you?\nHappy to give you a quick call.', gapMs: 0 },
    ]);
    const long = renderSms('word '.repeat(70));
    expect(long.ok).toBe(false);
    if (!long.ok) expect(long.reason).toBe('ceiling');
    expect(renderSms('  \n ').ok).toBe(false);
    // A person's own words: his punctuation and his line breaks as typed.
    const typed = renderSms('Sam,\nThat’s £40 plus fitting – Thursday suits.', { asTyped: true });
    expect(typed.bubbles).toEqual([{ text: 'Sam,\nThat’s £40 plus fitting – Thursday suits.', gapMs: 0 }]);
    expect(renderSms(' \n ', { asTyped: true }).ok).toBe(false);
  });

  it('costs a text in the encoding it needs: GSM 03.38 by septets, an extension character two, anything else UCS-2 for the whole text', () => {
    expect(smsCost('Hi Sam.')).toEqual({ encoding: 'gsm7', units: 7 });
    expect(smsCost('€')).toEqual({ encoding: 'gsm7', units: 2 });
    expect(smsCost('2 × 4')).toEqual({ encoding: 'ucs2', units: 5 });
    // A character outside the basic plane is two code units.
    expect(smsCost('😀')).toEqual({ encoding: 'ucs2', units: 2 });
    expect([GSM7_SINGLE, GSM7_MULTI, UCS2_SINGLE, UCS2_MULTI]).toEqual([160, 153, 70, 67]);
  });

  it('names the characters that make a text UCS-2, once each, in the order they first appear', () => {
    expect(nonGsmChars('Hi Sam, £40 plus fitting.')).toEqual([]);
    expect(nonGsmChars('2 × 4 and ½ a tin, 3 × 2')).toEqual(['×', '½']);
    expect(nonGsmChars('€5 [approx]')).toEqual([]);
  });
});
