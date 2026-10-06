import { describe, expect, it } from 'vitest';
import { bridgeScreen, bridgeWhisper, dialTwiml, screenTwiml, spokenTwiml } from './call-twiml';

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
  it('names where the job is, or what it is, and asks for a 1; silence hangs up', () => {
    expect(
      bridgeScreen({ businessName: 'Handy Services', area: 'Nottingham NG1', jobTitle: 'Fix a tap' }),
    ).toBe('Handy Services call about Nottingham NG1, press 1 to accept.');
    expect(bridgeScreen({ businessName: 'Handy Services', area: null, jobTitle: 'Fix a tap' })).toBe(
      'Handy Services call about Fix a tap, press 1 to accept.',
    );
    const twiml = screenTwiml('Polly.Amy-Neural', 'Press 1.', 'https://x.invalid/accept?a=1&b=2');
    expect(twiml).toContain('numDigits="1"');
    expect(twiml).toContain('action="https://x.invalid/accept?a=1&amp;b=2"');
    expect(twiml.indexOf('<Hangup/>')).toBeGreaterThan(twiml.indexOf('</Gather>'));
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
    expect(spokenTwiml('Polly.Amy-Neural', ['', '  '])).toBe(
      '<?xml version="1.0" encoding="UTF-8"?><Response/>',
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
