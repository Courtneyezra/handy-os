/**
 * The router's pre-filters (WORK-PACKAGES.md WP1 done-when: "pre-filter unit tests"; PRD.md
 * requirement 3): a known handyman's, supplier's or staff member's number, a system SMS, a bounce or
 * an auto-reply, and a bot's web form never reach the model, and a customer's words are never taken
 * for any of them.
 */
import { describe, expect, it } from 'vitest';
import {
  contactPrefilter,
  formBotReason,
  FORM_MIN_FILL_MS,
  ignoredReason,
  knownSupplierAddresses,
  prefilter,
  systemSmsReason,
} from './prefilter';
import type { ReceivedEmail } from './providers/types';

const email = (over: Partial<ReceivedEmail> = {}): ReceivedEmail => ({
  id: 'em_1',
  from: 'karen@example.invalid',
  to: ['desk@example.invalid'],
  subject: 'Overflowing gutters',
  text: 'Can you quote to clear the gutters?',
  html: null,
  headers: {},
  messageId: '<1@mail.example.invalid>',
  attachments: [],
  ...over,
});

/** Things customers write that must reach the model, whatever the channel. */
const CUSTOMER_WORDS = [
  'Can you replace the access code keypad on my front door?',
  'Your bill for the repair is wrong',
  'The tiles are out for delivery; can you fit them?',
  'The access code keypad needs replacing',
  'Your verification code is 123',
  'Your verification code is 123456789',
  'The data allowance covers the alarm',
  'Call 121 about the repair',
  'You have 2 new messages about the fence',
  'Your order is wrong',

  'Hi, my kitchen tap has started dripping constantly, can you quote to fix or replace it? NG9 2AB',
  'Can you send me the code for the key safe? Or shall I leave the door open',
  'The parcel of tiles I ordered arrived, can you fit them next week?',
  'What is your phone bill like for calls to landlines? Joking, can you fix my fence',
  'You have been great, thanks. Can I book the next job?',
  'No heating since this morning, radiators stone cold, can you look at it',
  'hello',
  'ok',
];

describe('known contacts', () => {
  it("a handyman's, a supplier's and staff's numbers are their business, never the lead agent's", () => {
    expect(contactPrefilter('handyman')).toEqual({
      reason: 'known_handyman',
      intent: 'handyman_ops',
      detail: 'handyman',
    });
    expect(contactPrefilter('supplier')).toEqual({
      reason: 'known_supplier',
      intent: 'supplier_or_spam',
      detail: 'supplier',
    });
    expect(contactPrefilter('staff')).toMatchObject({ reason: 'known_staff', intent: 'handyman_ops' });
    expect(contactPrefilter('customer')).toBeNull();
    expect(contactPrefilter('unknown')).toBeNull();
  });

  it('the known-suppliers setting is read as canonical numbers and addresses, and anything else is dropped', () => {
    expect(
      [
        ...knownSupplierAddresses(['+447700900123', 'Trade@Example.invalid', '07700 900124', 42, 'nonsense']),
      ].sort(),
    ).toEqual(['+447700900123', 'trade@example.invalid']);
    expect(knownSupplierAddresses(null).size).toBe(0);
    expect(knownSupplierAddresses({ a: 1 }).size).toBe(0);
  });
});

describe('system SMS', () => {
  it.each([
    ['Your verification code is 482913. Do not share it with anyone.', 'verification_code'],
    ['482913 is your Example login code', 'verification_code'],
    ['Use OTP 1234 to confirm', 'verification_code'],
    ['Your security code is 12345678', 'verification_code'],
    ['Your verification code is "482913"', 'verification_code'],
    ['Roaming charges apply outside the UK', 'carrier_notice'],
    ["You've used 80% of your data allowance this month", 'carrier_notice'],
    ['Welcome to Vodafone! Your SIM is now active', 'carrier_notice'],
    ['You have 2 new voicemail messages. Call 1571 to listen', 'voicemail_notice'],
    ['Your parcel could not be delivered. Reschedule at the link.', 'delivery_notice'],
    ['Your order is out for delivery today between 10 and 12', 'delivery_notice'],
  ])('%s is a %s', (text, label) => {
    expect(systemSmsReason(text)).toBe(label);
  });

  it.each([
    'Your verification code is 482913',
    "You've used 80% of your data allowance this month",
    'You have 2 new voicemail messages. Call 1571 to listen',
    'Your order is out for delivery',
  ])('customer language overrides every notice family: %s', (notice) => {
    for (const customer of [
      '?',
      'can you help',
      'could you help',
      'please help',
      'my tap is leaking',
      'I need a repair',
      'we need a repair',
    ]) {
      const text = `${notice}. ${customer}`;
      expect(systemSmsReason(text)).toBeNull();
      expect(prefilter({ channel: 'sms', text, contactKind: 'unknown' })).toBeNull();
    }
  });

  it.each(CUSTOMER_WORDS)('a customer writing "%s" is not a system message', (text) => {
    expect(systemSmsReason(text)).toBeNull();
  });
});

describe('email bounces and auto-replies', () => {
  it.each([
    [{ headers: { 'Auto-Submitted': 'auto-replied' } }, 'auto_submitted'],
    [{ headers: { 'X-Autoreply': 'yes' } }, 'auto_reply'],
    [{ headers: { Precedence: 'bulk' } }, 'precedence_bulk'],
    [{ headers: { Precedence: 'list' } }, 'precedence_list'],
    [{ headers: { 'X-Failed-Recipients': 'someone@example.invalid' } }, 'bounce'],
    [
      { headers: { 'Content-Type': 'multipart/report; report-type=delivery-status; boundary="b"' } },
      'bounce',
    ],
    [{ subject: 'Undeliverable: Your quote' }, 'bounce'],
    [{ subject: 'Mail delivery failed: returning message to sender' }, 'bounce'],
    [{ subject: 'Out of Office: back on Monday' }, 'auto_reply'],
    [{ subject: 'Automatic reply: Kitchen tap' }, 'auto_reply'],
    [{ from: 'no-reply@example.invalid' }, 'automated_sender'],
    [{ from: 'MAILER-DAEMON@example.invalid' }, 'automated_sender'],
  ] as const)('%o is ignored as %s', (over, reason) => {
    expect(ignoredReason(email(over as Partial<ReceivedEmail>))).toBe(reason);
  });

  it("a customer's email, including one about being out or a reply to our quote, is not ignored", () => {
    expect(ignoredReason(email())).toBeNull();
    expect(ignoredReason(email({ headers: { 'Auto-Submitted': 'no' } }))).toBeNull();
    expect(ignoredReason(email({ subject: 'Re: your quote for the fence' }))).toBeNull();
    expect(ignoredReason(email({ subject: "I'll be out of the house on Tuesday" }))).toBeNull();
  });
});

describe("the web form's bot check", () => {
  const message = 'Kitchen tap dripping, please quote.';

  it('a filled-in hidden field is a bot', () => {
    expect(formBotReason({ message, honeypot: 'https://example.invalid' })).toBe('honeypot');
    expect(formBotReason({ message, honeypot: '   ' })).toBeNull();
  });

  it('a form sent faster than a person types is a bot; no timing is not evidence', () => {
    expect(formBotReason({ message, elapsedMs: FORM_MIN_FILL_MS - 1 })).toBe('too_fast');
    expect(formBotReason({ message, elapsedMs: FORM_MIN_FILL_MS })).toBeNull();
    expect(formBotReason({ message, elapsedMs: null })).toBeNull();
    expect(formBotReason({ message })).toBeNull();
  });

  it('link stuffing is a bot; a link or two a person pastes is not', () => {
    expect(
      formBotReason({
        message: 'Cheap backlinks https://a.example.invalid https://b.example.invalid www.c.example.invalid',
      }),
    ).toBe('link_stuffing');
    expect(formBotReason({ message: 'Photos here: https://photos.example.invalid/abc' })).toBeNull();
  });
});

describe("the router's pre-filter", () => {
  it('a known contact is stopped on every channel, before anything is read', () => {
    for (const channel of ['whatsapp', 'sms', 'email', 'form'] as const)
      expect(prefilter({ channel, text: 'Running 20 min late', contactKind: 'handyman' })?.reason).toBe(
        'known_handyman',
      );
  });

  it('a system SMS is stopped on SMS only: a customer forwarding a code on WhatsApp still reaches the model', () => {
    const text = 'Your verification code is 482913';
    expect(prefilter({ channel: 'sms', text, contactKind: 'unknown' })).toEqual({
      reason: 'system_message',
      intent: 'supplier_or_spam',
      detail: 'verification_code',
    });
    expect(prefilter({ channel: 'whatsapp', text, contactKind: 'unknown' })).toBeNull();
  });

  it.each(CUSTOMER_WORDS)('a customer writing "%s" by SMS reaches the model', (text) => {
    expect(prefilter({ channel: 'sms', text, contactKind: 'customer' })).toBeNull();
    expect(prefilter({ channel: 'sms', text, contactKind: 'unknown' })).toBeNull();
  });
});
