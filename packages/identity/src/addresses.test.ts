/**
 * One phone identity: every spelling of a number is one E.164 key, and what cannot be read is refused.
 * The cases are the ones handyservices-app's normaliser was rewritten for.
 */
import { describe, expect, it } from 'vitest';
import { isDramaNumber, isUkNonMobile, parseAddress, parseEmail, parsePhone } from './addresses';

describe('parsePhone', () => {
  it('reads every spelling of one UK mobile as the same E.164 number', () => {
    for (const spelling of [
      '+447700900123',
      '07700 900123',
      '07700900123',
      '+44 7700 900123',
      '+44 (0)7700 900123',
      '0044 7700 900123',
      '447700900123@c.us',
      'whatsapp:+447700900123',
      '\u202a+44 7700 900123\u202c',
      '(07700) 900-123',
    ])
      expect(parsePhone(spelling), spelling).toBe('+447700900123');
  });

  it('reads a UK landline and a drama landline', () => {
    expect(parsePhone('0115 996 0123')).toBe('+441159960123');
    expect(parsePhone('01632 960123')).toBe('+441632960123');
  });

  it('trusts a number that states its own country', () => {
    expect(parsePhone('+1 646 555 0123')).toBe('+16465550123');
    expect(parsePhone('0061 491 570 006')).toBe('+61491570006');
    expect(parsePhone('whatsapp:+61491570006')).toBe('+61491570006');
  });

  it('reads full international digits with no plus only when they cannot be a UK number', () => {
    expect(parsePhone('12025550123@c.us')).toBe('+12025550123');
    expect(parsePhone('61491570006@c.us')).toBe('+61491570006');
  });

  it('never turns a foreign local number into a UK one', () => {
    // A Nigerian, an Indonesian and an Australian local form, each with a trunk zero.
    for (const foreign of ['0803 123 4567', '081234567890', '0491 570 006'])
      expect(parsePhone(foreign), foreign).toBeNull();
    // A New York number without its +1 is possible as UK and invalid as UK: refused, not re-read.
    expect(parsePhone('6465550123')).toBeNull();
  });

  it('refuses what is not a number', () => {
    for (const junk of [null, undefined, '', '   ', 'anonymous', 'no number', '+', '12', '+44', 'whatsapp:'])
      expect(parsePhone(junk), String(junk)).toBeNull();
  });
});

describe('what a number is', () => {
  it('knows a UK landline from a mobile, and leaves other countries alone', () => {
    expect(isUkNonMobile('+441159960123')).toBe(true);
    expect(isUkNonMobile('+442079460000')).toBe(true);
    expect(isUkNonMobile('+447700900123')).toBe(false);
    expect(isUkNonMobile('+16465550123')).toBe(false);
  });

  it('knows the drama ranges', () => {
    expect(isDramaNumber('+447700900123')).toBe(true);
    expect(isDramaNumber('+441632960123')).toBe(true);
    expect(isDramaNumber('+12025550123')).toBe(false);
    expect(isDramaNumber('+4477009001234')).toBe(false);
  });
});

describe('parseEmail', () => {
  it('lower-cases and trims, and drops a mailto and invisible marks', () => {
    expect(parseEmail('  Karen.Doyle@Example.INVALID ')).toBe('karen.doyle@example.invalid');
    expect(parseEmail('mailto:Karen@example.invalid')).toBe('karen@example.invalid');
    expect(parseEmail('\u200bkaren+jobs@example.invalid')).toBe('karen+jobs@example.invalid');
  });

  it('refuses what is not shaped like an address', () => {
    for (const junk of [
      null,
      '',
      'karen',
      'karen@',
      '@example.invalid',
      'karen@example',
      'a b@example.invalid',
    ])
      expect(parseEmail(junk), String(junk)).toBeNull();
  });
});

describe('parseAddress', () => {
  it('reads a number as a phone and an address as an email, each in its one spelling', () => {
    expect(parseAddress('07700 900123')).toEqual({ kind: 'phone_e164', value: '+447700900123' });
    expect(parseAddress('447700900123@c.us')).toEqual({ kind: 'phone_e164', value: '+447700900123' });
    expect(parseAddress('Karen@Example.invalid')).toEqual({ kind: 'email', value: 'karen@example.invalid' });
    expect(parseAddress('not an address')).toBeNull();
  });
});
