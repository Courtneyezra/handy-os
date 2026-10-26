/** The push to ring us (ruling 273): the business's own number, as people write it. Drama numbers only. */
import { describe, expect, it } from 'vitest';
import { ringUsLineText, spokenPhone } from './safety-lines';

describe('the push to ring us', () => {
  it.each([
    ['+447700900090', '07700 900090'],
    ['+441632960811', '01632 960811'],
  ])('reads %s as %s', (stored, spoken) => {
    expect(spokenPhone(stored)).toBe(spoken);
  });

  it('names the number in the business’s "we", asking for the ring once they are safe', () => {
    expect(ringUsLineText('+447700900090')).toBe(
      "As soon as you're safe, give us a ring on 07700 900090 and we'll talk you through it.",
    );
  });
});
