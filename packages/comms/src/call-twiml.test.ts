import { describe, expect, it } from 'vitest';
import * as twimlModule from './call-twiml';
import { PROPOSED_TEMPLATES } from '@handy-os/contracts';
import {
  OFFICE_BUSY_LINE,
  handymanBusyLine,
  handymanMissedLine,
  bridgeScreen,
  closedLine,
  dialTwiml,
  screenTwiml,
  spokenTwiml,
} from './call-twiml';

describe('nobody is whispered to (the founder, 23 Nov 2026)', () => {
  it('has no whisper and no office screen left to say', () => {
    for (const gone of [
      'bridgeWhisper',
      'benWhisper',
      'benInboundWhisper',
      'benScreenTwiml',
      'benCallScreenTwiml',
    ])
      expect(Object.keys(twimlModule)).not.toContain(gone);
  });

  it('dials with nothing said first and no page to fetch when there is no notice', () => {
    const twiml = dialTwiml({
      voice: 'Polly.Amy-Neural',
      before: [],
      callerId: '+447700900290',
      timeoutSeconds: 25,
      actionUrl: 'https://api.example.invalid/dialled',
      recordingStatusUrl: 'https://api.example.invalid/recording-status',
      to: '+447700900100',
      numberUrl: null,
      statusCallbackUrl: 'https://api.example.invalid/customer',
    });
    expect(twiml).toMatch(/^<\?xml[^>]*\?><Response><Dial /);
    expect(twiml).not.toContain('<Say');
    expect(twiml).not.toContain(' url=');
    // Still recorded.
    expect(twiml).toContain('record="record-from-answer-dual"');
  });

  it('tells a caller the line is busy in one short line', () => {
    expect(OFFICE_BUSY_LINE).toBe(
      "Sorry, we're on another call just now. We'll ring you back as soon as we're free.",
    );
  });

  it('tells a caller her handyman missed her, or is on another call, and that he will ring back', () => {
    expect(handymanMissedLine('Dan')).toBe(
      "Sorry, Dan couldn't take your call just now. They've been told you rang and will ring you back.",
    );
    expect(handymanBusyLine('Dan')).toBe(
      "Sorry, Dan is on another call just now. They've been told you rang and will ring you back.",
    );
    // With no name on record he is "your handyman". Nothing says the office will ring.
    expect(handymanMissedLine(null)).toMatch(/^Sorry, your handyman couldn't take your call/);
    expect(handymanBusyLine(null)).toMatch(/^Sorry, your handyman is on another call/);
    for (const line of [handymanMissedLine('Dan'), handymanBusyLine(null)])
      expect(line).not.toMatch(/\bwe('ll| will)\b/i);
    // The text she is sent is the same sentence as the approved copy for a shut window.
    expect(PROPOSED_TEMPLATES.handyman_missed_call_v1!.body.replace('{{1}}', 'Dan')).toBe(
      handymanMissedLine('Dan'),
    );
  });
});

describe("a handyman's inbound screen", () => {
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

describe("the customer's leg", () => {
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

  it('lets a key interrupt the screen', () => {
    expect(screenTwiml('Polly.Amy-Neural', 'Press 1.', 'https://x.invalid/a')).toContain('bargeIn="true"');
  });
});

describe('the dial', () => {
  it('shows the business number, records both legs, and says a notice only when one is set', () => {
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

  it('dials a SIP address as <Sip>, with the same caller id, ring time, action and recording', () => {
    const dial = {
      voice: 'Polly.Amy-Neural',
      before: ['This call is recorded so it can be kept on the job.'],
      callerId: '+447700900290',
      timeoutSeconds: 25,
      actionUrl: 'https://api.example.invalid/inbound-result?leg=business',
      recordingStatusUrl: 'https://api.example.invalid/recording-status',
      numberUrl: 'https://api.example.invalid/direct',
      statusCallbackUrl: null,
    };
    const sip = dialTwiml({ ...dial, to: 'sip:office@handy-test.sip.twilio.com' });
    expect(sip).toContain(
      '<Sip url="https://api.example.invalid/direct" method="POST">sip:office@handy-test.sip.twilio.com</Sip>',
    );
    expect(sip).not.toContain('<Number');
    // Nothing but the noun differs from the same dial to a handset.
    const handset = dialTwiml({ ...dial, to: '+447700900100' });
    expect(handset).toContain('<Number url="https://api.example.invalid/direct" method="POST">');
    expect(sip.replace(/<Sip[^>]*>[^<]*<\/Sip>/, '')).toBe(
      handset.replace(/<Number[^>]*>[^<]*<\/Number>/, ''),
    );
  });

  it('leaves the recording off when the call is not recorded', () => {
    const twiml = dialTwiml({
      voice: 'Polly.Amy-Neural',
      before: [],
      callerId: '+447700900290',
      timeoutSeconds: 30,
      actionUrl: 'https://api.example.invalid/dialled',
      recordingStatusUrl: null,
      to: '+447700900201',
      numberUrl: null,
      statusCallbackUrl: null,
    });
    expect(twiml).not.toContain('record=');
  });
});

describe('the closed line', () => {
  it("reads an unscoped enquiry plainly on a handyman's screen", () => {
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
