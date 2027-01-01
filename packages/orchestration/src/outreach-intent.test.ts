/**
 * Intent: HAO-1815 part outreach-records. A prospect's call is asked for by their own current words:
 * "Could Ben ring at ten?" asks for one, examples by email do not, and a quoted or withdrawn request
 * is not a request. The replies are invented.
 */
import { describe, expect, it } from 'vitest';
import { callIntent, ownWords } from './outreach';

describe('what a prospect’s reply says about a call', () => {
  it.each([
    ['Could Ben ring at ten?', 'ask'],
    ['Yes please, ring me tomorrow', 'ask'],
    ['Can someone call me on Thursday?', 'ask'],
    ['Could you send some examples of your work by email?', null],
    ['Thanks, that sounds interesting.', null],
    ['Please do not call, email only.', 'decline'],
    ['Actually no, do not call me.', 'decline'],
  ])('reads %j as %s', (body, intent) => {
    expect(callIntent(body)).toBe(intent);
  });

  it('ignores what the reply quotes of our earlier message', () => {
    const quoted =
      'Thanks.\n\nOn Tue, 29 Dec, Handy Services wrote:\n> reply and we will call you\n> ring me back';
    expect(ownWords(quoted)).toBe('Thanks.\n');
    expect(callIntent(quoted)).toBeNull();
    expect(callIntent('> ring me back\nNo thanks')).toBeNull();
  });
});
