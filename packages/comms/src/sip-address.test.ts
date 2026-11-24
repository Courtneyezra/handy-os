/** What the office softphone's SIP domain posts: its own address, and the number it dialled. */
import { describe, expect, it } from 'vitest';
import { isOfficeSip, sipDialledNumber } from './sip-address';

const OFFICE = 'sip:office@handy-test.sip.twilio.com';

describe('the office softphone’s address', () => {
  it('is the same user on the same SIP domain, however Twilio spells the rest', () => {
    for (const from of [
      OFFICE,
      'sip:Office@handy-test.sip.twilio.com',
      'sip:office@handy-test.sip.twilio.com:5060',
      'sip:office@handy-test.sip.twilio.com;transport=tls',
      'sip:office@handy-test.sip.dublin.twilio.com',
      '"Office" <sip:office@handy-test.sip.twilio.com>',
    ])
      expect(isOfficeSip(OFFICE, from), from).toBe(true);
  });

  it('is nobody else: another user, another domain, another host, a number, or nothing set', () => {
    for (const from of [
      'sip:other@handy-test.sip.twilio.com',
      'sip:office@another.sip.twilio.com',
      'sip:office@handy-test.sip.twilio.com.example.invalid',
      'sip:office@example.invalid',
      '+447700900123',
      '',
    ])
      expect(isOfficeSip(OFFICE, from), from).toBe(false);
    expect(isOfficeSip(null, OFFICE)).toBe(false);
  });
});

describe('the number a softphone dialled', () => {
  it('is read from the user of To by the one phone parser', () => {
    for (const to of [
      'sip:07700900123@handy-test.sip.twilio.com',
      'sip:+447700900123@handy-test.sip.twilio.com',
      'sip:%2B447700900123@handy-test.sip.twilio.com',
      'sip:00447700900123@handy-test.sip.twilio.com;user=phone',
      'sip:447700900123@handy-test.sip.dublin.twilio.com:5061',
    ])
      expect(sipDialledNumber(to), to).toBe('+447700900123');
  });

  it('is null for a short code, a name, a bad escape, or an address that is not on a Twilio SIP domain', () => {
    for (const to of [
      'sip:999@handy-test.sip.twilio.com',
      'sip:office@handy-test.sip.twilio.com',
      'sip:%E0%A4%A@handy-test.sip.twilio.com',
      'sip:07700900123@example.invalid',
      '07700900123',
      '',
    ])
      expect(sipDialledNumber(to), to).toBeNull();
  });
});
