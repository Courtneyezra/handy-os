import { describe, expect, it } from 'vitest';
import { detectOptOut, isBareAcknowledgement, isClearYes, qualifiedStop } from './opt-out-detect';
import { optOutCovers } from '@handy-os/identity';

describe('carrier keyword boundary', () => {
  it.each(['STOP', 'stop', ' Stop ', ' stop ', 'unsubscribe', 'Unsubscribe'])(
    'withdraws all contact for the whole keyword %s',
    (body) => {
      const result = detectOptOut(body)!;
      expect(result).toMatchObject({ scope: 'all', rule: 'exact' });
      expect(optOutCovers(result.scope, 'service_reply', { channel: 'call' })).toBe(true);
      expect(optOutCovers(result.scope, 'service_reply', { channel: 'whatsapp' })).toBe(true);
    },
  );
  it.each([
    'STOP!',
    'Unsubscribe.',
    ' stop! ',
    'Unsubscribe!',
    'Stop.',
    'S.T.O.P',
    'STOP🤚',
    '(Unsubscribe)',
    'STOP!!',
    'Please stop',
    'S T O P',
    'S.T.O.P',
    'STOP✅',
    '(STOP!)',
    'Unsubscribe!!',
    'STOP ALL',
    'Can you stop the leak?',
    'Please do not call me.',
    'STOP\nI have received no messages',
    '',
    null,
  ])('leaves non-keyword %s to structured classification', (body) => expect(detectOptOut(body)).toBeNull());
});

// Ruling 277: a clear yes to the stop's one question lifts the stop; anything else leaves it.
describe("the stop's question", () => {
  it.each([
    'Yes',
    'YES',
    'Yup',
    'Sure',
    'ok',
    'okay',
    'Sorry, that was a mistake, yes',
    'yes please',
    'Yes please!',
    'Yeah',
    'yep',
    'Ok yes',
    'Yes thanks 👍',
    'Please do',
    'Yes please, I would very much like to continue. Apologies again for the confusion.',
    'Yeah sorry, carry on',
    'Carry on please',
    'Keep going',
    'Continue',
    'Keep hearing from you please',
    'Go ahead',
    'Thank you for confirming, and I do want to keep going, so yes please.',
    // The sweep's s011 in batch 3's live re-play: the yes was refused on "about the job" and "patience".
    'Yes, please, I would very much like to continue hearing about the job. Thank you very much for your patience.',
  ])('reads %s as a clear yes', (body) => expect(isClearYes(body)).toBe(true));
  it.each([
    'no thanks',
    'No',
    'Not really',
    'Yes please, continue in two weeks',
    'Continue in two weeks',
    'Yes please, continue in 14 days',
    'Yes please, continue whenever convenient',
    'Yes?',
    'Yes, from next month please',
    'Yes, later please',
    'Yes, after the job',
    'Yes, when I get home',
    'Yes, wait until Friday',
    'Yes, tomorrow please',
    'Yes, next week please',
    'Yes, once I have decided',
    'Yes, if you can do it cheaply',
    'Yes, carry on after tomorrow',
    'Yes, continue when I am ready',
    'Yes, keep going once I confirm',
    'Yes, go ahead provided I approve',
    'Yes, the booking is on Tuesday',
    'yes but not now',
    'yes stop',
    'Yes. What was the price for the gutters?',
    "Yes please, but don't message me after the job",
    'Yes, stop them all',
    'Yes I meant to stop',
    'Yeah maybe later',
    'maybe',
    '👍',
    '',
    null,
  ])('does not read %s as a clear yes', (body) => expect(isClearYes(body)).toBe(false));
  it.each(['Thanks', 'ok', 'Ok thanks.', 'Cheers!', '👍', 'thank you'])(
    'reads %s as a bare acknowledgement',
    (body) => expect(isBareAcknowledgement(body)).toBe(true),
  );
  it.each(['Sorry, my son sent that.', 'What was the price for the gutters again?', 'Yes', '', null])(
    'does not read %s as a bare acknowledgement',
    (body) => expect(isBareAcknowledgement(body)).toBe(false),
  );
});

// Ruling 277: a stop put off or made conditional is asked about once, never taken as sure.
describe('a qualified stop', () => {
  it.each([
    "Can you stop with the messages for now, I'll be in touch when I've decided",
    'Stop messaging me for the moment please',
    "Hold off for a bit, I'll let you know",
    'No more messages until I have decided',
  ])('reads %s as qualified', (body) => expect(qualifiedStop(body)).toBe(true));
  it.each([
    'Stop',
    'Please stop messaging me',
    'Stop all messages, I am not interested',
    'unsubscribe',
    null,
  ])('does not read %s as qualified', (body) => expect(qualifiedStop(body)).toBe(false));
});
