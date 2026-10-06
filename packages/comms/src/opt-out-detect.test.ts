/**
 * What is an opt-out and what is a customer talking about their tap. The cases are the ones
 * handyservices-app's detector was tuned on.
 */
import { describe, expect, it } from 'vitest';
import { detectOptOut } from './opt-out-detect';

describe('detectOptOut', () => {
  it('reads a bare keyword, with or without politeness, as a marketing opt-out', () => {
    for (const text of [
      'STOP',
      'stop',
      'Stop.',
      'please stop, thanks',
      'S T O P',
      'Unsubscribe',
      'opt out',
      'STOP!!',
      'ok stop mate',
    ])
      expect(detectOptOut(text), text).toMatchObject({ scope: 'marketing', rule: 'exact' });
  });

  it('reads "leave me alone" in its forms as a do-not-contact', () => {
    for (const text of [
      'do not contact me',
      "Don't contact me",
      'STOP ALL',
      'delete my number',
      'Leave me alone',
      'never contact me again',
    ])
      expect(detectOptOut(text), text).toMatchObject({ scope: 'all' });
    expect(detectOptOut('Please do not contact me again about this')).toMatchObject({
      scope: 'all',
      rule: 'phrase',
    });
  });

  it('reads a full phrase inside a short message', () => {
    expect(detectOptOut('please can you unsubscribe me from this')).toMatchObject({
      scope: 'marketing',
      rule: 'phrase',
    });
    expect(detectOptOut('please stop sending me these messages')).toMatchObject({ scope: 'marketing' });
    expect(detectOptOut("I've gone with someone else, please stop messaging me")).toMatchObject({
      scope: 'marketing',
    });
  });

  it('leaves a customer talking about their job alone', () => {
    for (const text of [
      'can you stop the leak',
      'stop by on Tuesday',
      "the tap won't stop dripping",
      'can you stop sending someone round on Fridays',
      'cancel',
      'remove',
      'no more',
      'I need to end the tenancy and want the flat repainted',
      '',
      null,
    ])
      expect(detectOptOut(text), String(text)).toBeNull();
  });

  it('does not read a phrase out of a long message', () => {
    const long =
      'Hi, the boiler engineer said to unsubscribe from the old service plan, which I have done, and now I need someone to come and look at the radiators in the back bedroom and the hall, both are cold at the bottom.';
    expect(detectOptOut(long)).toBeNull();
  });
});
