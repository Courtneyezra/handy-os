import { describe, expect, it } from 'vitest';
import {
  detectOptOut,
  isStandaloneReminderRefusal,
  isBareAcknowledgement,
  isClearYes,
  qualifiedStop,
} from './opt-out-detect';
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
    'I want to really continue',
    'I would very much like to carry on',
    "I'd like to keep hearing from you",
    'I wish to go ahead',
    'I am happy to keep in touch',
    'I am keen to keep me posted',
    'Please really continue',
    'Yes please, I still want the old shelves removed',
    'Yes, carry on, you will need to remove the old tap',
    'Yes please, take the old door off its hinges',
    'Please continue',
    'Carry on',
    'I want to keep going',
    "I'd still like to hear",
    'Yes please, sent stop by mistake',
    'Yes please, my son sent stop',
    "Yes please, didn't mean to send stop",
    'Yes please, continue with fixing my blocked sink',
    'Yes please, the drain is still blocked',
    'Yes, the door will not block the hallway',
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
    // The sweep of 5 Nov 2026 (s011): a wordy yes kept the stop and the customer was never written to again.
    'Yes, please, I would very much like to keep going with getting my TV on the wall. Sorry again for the mix-up.',
    'Yes, please, I would very much like to keep going',
    "Yes please! Sorry, I didn't mean to send stop, I meant to type stop by any time.",
    'Yes please, sorry but that stop was a mistake',
    'Yes please, my son sent "Stop" by accident',
    'Oh yes definitely, the shelves are still in their boxes',
    'Yeah go on then, it is a 55 inch telly on a brick wall',
    "Sorry about that, the stop was a mistake. I'd still like to hear about the job",
    'Absolutely, keep me posted',
    'Yes, I never wanted you to stop messaging me',
    "Yes please, I don't want you to stop",
    'Yes, please, I would very much like to keep going. I did not mean to send that stop message at all, it was a mistake.',
    "Yes please, if that's ok",
    'Yes, no worries',
    // A question in another sentence does not unsay the yes: as two messages it always lifted the stop.
    'Yes. What was the price for the gutters?',
    'Yes please, I do want to keep hearing. Could we pick up where we left off?',
  ])('reads %s as a clear yes', (body) => expect(isClearYes(body)).toBe(true));
  it.each([
    'I need to decide whether to continue',
    'not sure whether to carry on',
    'thinking about whether to keep going',
    'should we continue',
    'I am considering continuing',
    'I am wondering about continuing',
    'I sent stop',
    'Yes I sent stop',
    'block this number',
    'block you',
    'I have blocked you',
    'Yes please, block this number',
    'Yes please, block you',
    'Yes please, I have blocked you',
    'Yes, block my number',
    'Yes, block us',
    'Yes, block me',
    'Yes, block the number',
    'Yes, block your number',
    'Yes, block these messages',
    'Yes, I am blocking you',
    'I want to understand what you mean by continue',
    'I would like to know if I can continue later',
    'I want to think about whether to carry on',
    'Yes, please remove my number from your list',
    'take me off your list',
    'remove my details',
    'delete my number',
    'take my number off',
    'Yes, take me off your list',
    'Yes, remove my details',
    'Yes, delete my number',
    'Yes, take my number off',
    'Yes, please remove this number from your list',
    'Yes, take us off your list',
    'Yes, remove my phone number',
    'remove us please',
    'delete all my details',
    'take my mobile off your system',
    'wipe my data',
    'Yes, remove us please',
    'Yes, delete all my details',
    'Yes, take my mobile off your system',
    'Yes, wipe my data',
    'Yes, erase our information',
    'Yes, drop the contact record',
    'Yes, opt out our email',
    'Yes, unsubscribe this email',
    'Yes, remove the mailing list',
    'Yes, erase the database',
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
    "Yes please, but don't message me after the job",
    // A refusal, or a stop said again, whatever else the reply says.
    "No, I don't want to keep going",
    "I didn't want to keep going",
    'Yes I do want you to stop',
    "Yes I sent it, I don't want it",
    "I don't want you to keep going",
    'Yes, unsubscribe me please',
    'Please stop',
    'No more messages please, I have found someone else',
    'Yes I sent stop because I want you to stop',
    // Neither a yes nor a no: the stop stands.
    'What do you mean?',
    'Who is this?',
    'Yes? I thought I had already said',
    'Should I carry on?',
    'Ok thanks for letting me know',
    'I said yes to my husband about the TV',
    "Sorry, I didn't mean that",
    'It is a 55 inch TV on a brick wall',
    'Yes maybe, I will think about it',
    'Yes, in a few weeks',
    'Yes please, from Monday',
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

// HAO-1956: a refusal of quote reminders. The engineering call on its review: an opt-out is written in code
// only for a message that is nothing but the refusal; a question or anything said beside it goes to the
// model and writes none. The labelled set below includes the 16 messages of that review's probe.
describe('a refusal of reminders', () => {
  it.each([
    'NO REMINDERS',
    'No reminders',
    'No reminders please',
    'no more reminders!',
    'No more reminders',
    "Please don't send me any reminders",
    'Dont text me reminders thanks',
    'stop the reminders',
    'Stop the reminders, please',
    "I don't want any more reminders",
    'NO REMINDERS\n',
    'No quote reminders',
    'Thanks, but please no reminders. Cheers',
  ])('is written from %j alone', (body) => {
    expect(isStandaloneReminderRefusal({ body })).toBe(true);
  });

  it.each([
    // Questions, with or without the mark: the review's probe found these written as refusals.
    'Can you stop the reminders?',
    'Can you stop sending reminders?',
    'Do you stop sending reminders?',
    'Will you stop sending reminders if I say so?',
    'Will there be no more reminders?',
    'Are there any reminders on my account?',
    'Can I have no reminders?',
    'Can I have no reminders',
    'Could you stop the reminders please',
    // A refusal's own words, asked: only the question mark tells these apart.
    'No reminders?',
    'Stop the reminders?',
    'Please, no more reminders?',
    'NO REMINDERS？',
    '¿No reminders',
    // Only whitespace and plain sentence punctuation may stand beside the words: any other mark or
    // symbol, listed here or not, leaves the message for the model (the engineering call at the review's stop).
    'NO REMINDERS❓',
    'No reminders՞',
    'NO REMINDERS ✓',
    'NO REMINDERS 🙏',
    // The check is made on the text as it came, before any folding: only plain ASCII letters, digits,
    // spaces, ". , !" and an apostrophe between two letters (the engineering call at the review's third stop).
    'NO REMINDERS\u037E',
    '‘NO REMINDERS’',
    "'NO REMINDERS'",
    'ＮＯ ＲＥＭＩＮＤＥＲＳ',
    'NO REMINDERS\n\n',
    // A refusal beside anything else: the rest is for the model to read.
    'No reminders, and delete my data',
    'NO REMINDERS, never call me',
    'No reminders thanks. Can you call me instead?',
    'No reminders. Also I want the job done by Friday.',
    'I dont want reminders but I do want the quote',
    'Please stop reminders and call me, no calls please',
    'Please stop sending reminders and delete my data',
    'Stop the reminders and never call me',
    'NO REMINDERS and never call me',
    'No reminders but please keep the quote open',
    'No reminders. Also please stop all messages and delete my data',
    'No reminders please.\n\nSam Jones',
    // Words in another script are something else said: here a request for no calls.
    'NO REMINDERS. 不要打电话',
    'No reminders, pas d’appels',
    // No refusal at all.
    'No more reminders have come through, what happened?',
    'No reminders have arrived',
    'No reminders have come through since the quote',
    'No more reminders have arrived, is my quote still open?',
    'Thanks for the reminder',
    'Please remind me tomorrow',
    'No worries, I will book it tonight',
    'Can you send me a reminder on Friday?',
    'I did not get the reminder',
    "Don't stop sending reminders",
    'Please do not stop the reminders, they help',
    'STOP',
    '',
    null,
  ])('is not written from %j', (body) => {
    expect(isStandaloneReminderRefusal({ body })).toBe(false);
  });

  // An email reply keeps its subject, which is read with the body.
  it.each([
    [{ subject: 'Re:', body: 'NO REMINDERS' }, false],
    [{ subject: 'NO REMINDERS', body: '' }, true],
    [{ subject: 'Re: Your quote', body: 'NO REMINDERS' }, false],
    [{ subject: 'Re: Your quote from Handy', body: 'No reminders please.\n\nThanks' }, false],
    [{ subject: 'Delete my data', body: 'No reminders please' }, false],
    [{ subject: 'Re: Your quote', body: 'Thanks, I will book on Friday' }, false],
    [{ subject: 'No reminders?', body: 'No reminders' }, false],
  ] as const)('reads %j as a refusal alone: %s', (message, expected) => {
    expect(isStandaloneReminderRefusal(message)).toBe(expected);
  });

  it('is no stop: a plain STOP is read by detectOptOut and a refusal of reminders is not', () => {
    expect(detectOptOut('NO REMINDERS')).toBeNull();
    expect(detectOptOut('STOP')).toMatchObject({ scope: 'all' });
  });
});
