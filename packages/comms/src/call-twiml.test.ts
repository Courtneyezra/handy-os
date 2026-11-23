import { describe, expect, it } from 'vitest';
import {
  BEN_SCREEN_SECONDS,
  benCallScreenTwiml,
  benInboundWhisper,
  benScreenTwiml,
  benWhisper,
  bridgeScreen,
  bridgeWhisper,
  closedLine,
  dialTwiml,
  screenTwiml,
  spokenTwiml,
} from './call-twiml';

describe('the whisper', () => {
  const job = 'Fix the dripping kitchen tap';

  it('names the business, the customer and the job, and speaks a number as a customer', () => {
    expect(
      bridgeWhisper({ businessName: 'Handy Services', customerName: 'Test Customer', jobTitle: job }),
    ).toBe(`Handy Services call. Test Customer, ${job}. Connecting you now.`);
    for (const customerName of [null, '', 'Unknown', '+447700900201', 'A'.repeat(41)]) {
      expect(bridgeWhisper({ businessName: 'Handy Services', customerName, jobTitle: job })).toBe(
        `Handy Services call. A customer, ${job}. Connecting you now.`,
      );
    }
    expect(
      bridgeWhisper({ businessName: 'Handy Services', customerName: '+447700900201', jobTitle: null }),
    ).toBe('Handy Services call. A customer. Connecting you now.');
  });
});

describe('the screen', () => {
  it('names the job and where it is, and asks for a 1; silence hangs up', () => {
    expect(
      bridgeScreen({ businessName: 'Handy Services', area: 'Nottingham NG1', jobTitle: 'Fix a tap' }),
    ).toBe('Handy Services call about Fix a tap in Nottingham NG1, press 1 to accept.');
    expect(bridgeScreen({ businessName: 'Handy Services', area: 'Nottingham NG1', jobTitle: null })).toBe(
      'Handy Services call about Nottingham NG1, press 1 to accept.',
    );
    expect(bridgeScreen({ businessName: 'Handy Services', area: null, jobTitle: 'Fix a tap' })).toBe(
      'Handy Services call about Fix a tap, press 1 to accept.',
    );
    const twiml = screenTwiml('Polly.Amy-Neural', 'Press 1.', 'https://x.invalid/accept?a=1&b=2');
    expect(twiml).toContain('numDigits="1"');
    expect(twiml).toContain('action="https://x.invalid/accept?a=1&amp;b=2"');
    expect(twiml.indexOf('<Hangup/>')).toBeGreaterThan(twiml.indexOf('</Gather>'));
  });
});

describe("Ben's call-now screen (the founder, 19 Nov 2026)", () => {
  it('is one short line with "Press 1" inside it: first name, job, area', () => {
    expect(
      benWhisper({
        businessName: 'Handy',
        customerName: 'Georgina Example',
        jobTitle: 'bed assembly',
        area: 'Clifton',
      }),
    ).toBe('Handy call: Georgina, bed assembly, Clifton. Press 1.');
    // What the record does not hold is left out; an unscoped enquiry and an unknown name read plainly.
    expect(
      benWhisper({ businessName: 'Handy', customerName: null, jobTitle: 'New enquiry', area: null }),
    ).toBe('Handy call: a customer, new enquiry. Press 1.');
    expect(
      benWhisper({
        businessName: 'Handy',
        customerName: '+447700900201',
        jobTitle: 'Fix a tap',
        area: 'Nottingham NG1',
      }),
    ).toBe('Handy call: a customer, Fix a tap, Nottingham NG1. Press 1.');
  });

  it('says only the whisper, lets a key interrupt it, and gives 8 seconds after it to press 1', () => {
    const whisper = 'Handy call: Georgina, bed assembly, Clifton. Press 1.';
    const twiml = benCallScreenTwiml('Polly.Amy-Neural', whisper, 'https://x.invalid/accept');
    expect(BEN_SCREEN_SECONDS).toBe(8);
    expect(twiml).toBe(
      '<?xml version="1.0" encoding="UTF-8"?><Response>' +
        '<Gather input="dtmf" numDigits="1" timeout="8" bargeIn="true" action="https://x.invalid/accept" method="POST">' +
        `<Say voice="Polly.Amy-Neural">${whisper}</Say>` +
        '</Gather><Hangup/></Response>',
    );
    // No recording notice and no second "press 1" on the screen: the notice is said after the press.
    expect(twiml.match(/<Say /g)).toHaveLength(1);
  });

  it("asks for a background machine reading on the customer's leg, so a voicemail is a miss", () => {
    const twiml = dialTwiml({
      voice: 'Polly.Amy-Neural',
      before: [],
      callerId: '+447700900290',
      timeoutSeconds: 30,
      actionUrl: 'https://api.example.invalid/dialled',
      recordingStatusUrl: null,
      to: '+447700900100',
      numberUrl: 'https://api.example.invalid/notice',
      statusCallbackUrl: 'https://api.example.invalid/customer',
      amdStatusCallbackUrl: 'https://api.example.invalid/amd?a=1&b=2',
    });
    // On a dialled noun Twilio always detects asynchronously: the customer is connected at once.
    expect(twiml).toContain(
      '<Number url="https://api.example.invalid/notice" method="POST" statusCallback="https://api.example.invalid/customer" statusCallbackEvent="answered" statusCallbackMethod="POST" machineDetection="Enable" amdStatusCallback="https://api.example.invalid/amd?a=1&amp;b=2" amdStatusCallbackMethod="POST">+447700900100</Number>',
    );
    expect(twiml).not.toMatch(/asyncAmd|machineDetectionTimeout/);
  });

  it("keeps the inbound screen's notice and key prompt, also interruptible", () => {
    const twiml = benScreenTwiml(
      'Polly.Amy-Neural',
      'Handy call from Robin.',
      'Recorded.',
      'https://x.invalid/a',
    );
    expect(twiml).toContain('bargeIn="true"');
    expect(twiml).toContain('<Say voice="Polly.Amy-Neural">Recorded.</Say>');
    expect(twiml).toContain('<Say voice="Polly.Amy-Neural">Press 1 to connect.</Say></Gather>');
  });
});

describe('the dial', () => {
  it('shows the business number, records both legs, and says nothing when there is nothing to say', () => {
    const twiml = dialTwiml({
      voice: 'Polly.Amy-Neural',
      before: ['This call is recorded so it can be kept on the job.', ''],
      callerId: '+447700900290',
      timeoutSeconds: 25,
      actionUrl: 'https://api.example.invalid/dialled',
      recordingStatusUrl: 'https://api.example.invalid/recording-status',
      to: '+447700900100',
      numberUrl: 'https://api.example.invalid/notice',
      statusCallbackUrl: 'https://api.example.invalid/customer',
    });
    expect(twiml).toContain('callerId="+447700900290"');
    expect(twiml).toContain('record="record-from-answer-dual"');
    expect(twiml).toContain('ringTone="uk"');
    expect(twiml).toContain('<Number url="https://api.example.invalid/notice" method="POST"');
    expect(twiml).toContain('+447700900100');
    // With no reading asked for, no detection runs.
    expect(twiml).not.toMatch(/machineDetection|amdStatusCallback/i);
    expect(spokenTwiml('Polly.Amy-Neural', ['', '  '])).toBe(
      '<?xml version="1.0" encoding="UTF-8"?><Response/>',
    );
  });

  it('dials a SIP address as <Sip>, with the same caller id, ring time, action, recording and screen', () => {
    const dial = {
      voice: 'Polly.Amy-Neural',
      before: ['This call is recorded so it can be kept on the job.'],
      callerId: '+447700900290',
      timeoutSeconds: 25,
      actionUrl: 'https://api.example.invalid/inbound-result?leg=business',
      recordingStatusUrl: 'https://api.example.invalid/recording-status',
      numberUrl: 'https://api.example.invalid/whisper',
      statusCallbackUrl: null,
    };
    const sip = dialTwiml({ ...dial, to: 'sip:office@handy-test.sip.twilio.com' });
    expect(sip).toContain(
      '<Sip url="https://api.example.invalid/whisper" method="POST">sip:office@handy-test.sip.twilio.com</Sip>',
    );
    expect(sip).not.toContain('<Number');
    // Nothing but the noun differs from the same dial to a handset.
    const handset = dialTwiml({ ...dial, to: '+447700900100' });
    expect(handset).toContain('<Number url="https://api.example.invalid/whisper" method="POST">');
    expect(sip.replace(/<Sip[^>]*>[^<]*<\/Sip>/, '')).toBe(
      handset.replace(/<Number[^>]*>[^<]*<\/Number>/, ''),
    );
  });

  it('leaves the recording off when the call is not recorded', () => {
    const twiml = dialTwiml({
      voice: 'Polly.Amy-Neural',
      before: ['Handy Services call. Test Customer. Connecting you now.'],
      callerId: '+447700900290',
      timeoutSeconds: 30,
      actionUrl: 'https://api.example.invalid/dialled',
      recordingStatusUrl: null,
      to: '+447700900201',
      numberUrl: null,
      statusCallbackUrl: null,
    });
    expect(twiml).not.toContain('record=');
    expect(twiml).toContain('Test Customer');
  });
});

describe("Ben's inbound screen and the closed line", () => {
  it('names who is calling, a withheld number as one, and an enquiry as it reads, never a number', () => {
    const base = { businessName: 'Handy Services', jobTitle: null, area: null, withheld: false };
    expect(benInboundWhisper({ ...base, customerName: 'Sam' })).toBe('Handy Services call from Sam.');
    expect(benInboundWhisper({ ...base, customerName: '+447700900201' })).toBe(
      'Handy Services call from a customer.',
    );
    expect(benInboundWhisper({ ...base, customerName: 'Withheld number', withheld: true })).toBe(
      'Handy Services call from a withheld number.',
    );
    expect(
      benInboundWhisper({ ...base, customerName: 'Sam', jobTitle: 'New enquiry', area: 'Beeston NG9' }),
    ).toBe('Handy Services call from Sam, about a new enquiry, in Beeston NG9.');
    expect(bridgeScreen({ businessName: 'Handy Services', area: null, jobTitle: 'New enquiry' })).toBe(
      'Handy Services call about a new enquiry, press 1 to accept.',
    );
  });

  it('says when we ring back, naming the day only when it is not the next morning', () => {
    expect(closedLine({ hour: 8, weekday: null })).toBe("We're closed now, we'll ring you back from 8am.");
    expect(closedLine({ hour: 8, weekday: 1 })).toBe(
      "We're closed now, we'll ring you back on Monday from 8am.",
    );
    expect(closedLine({ hour: 13, weekday: null })).toBe("We're closed now, we'll ring you back from 1pm.");
  });
});
