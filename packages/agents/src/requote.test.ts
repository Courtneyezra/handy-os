import { describe, expect, it } from 'vitest';
import type { CaseFile, Turn } from '@handy-os/desk';
import { confirmsRequote, requoteConfirmedBy } from './requote';
import { quoteGoneRefusal } from './tools/lead/tools';

const turn = (id: string, direction: 'inbound' | 'outbound', body: string) =>
  ({ id, direction, body }) as unknown as Turn;

describe('confirm before re-pricing (the founder, 26 Nov 2026)', () => {
  const asked = [
    turn('t1', 'inbound', 'What if I just stick with the floor for now, how much will that be'),
    turn(
      't2',
      'outbound',
      'The floor on its own is £140.00.\n\nJust the floor then? Shall we update your quote?',
    ),
  ];

  it('reads a yes, and nothing that says otherwise, as her yes', () => {
    for (const yes of ['Yes please', 'yeah go on', 'Ok', 'Sure, thanks'])
      expect(requoteConfirmedBy(yes)).toBe(true);
    for (const no of ['No leave it', "Yes but don't change it yet", 'Not now', 'How long would it take?'])
      expect(requoteConfirmedBy(no)).toBe(false);
  });

  it('re-prices only on a yes to the desk asking to update the quote, on the turn after the change', () => {
    const yes = turn('t3', 'inbound', 'Yes please');
    const file = { turns: [...asked, yes], requoteAskedTurnId: 't1' } as unknown as CaseFile;
    expect(confirmsRequote(file, yes)).toBe(true);
    // The change's own turn is never its confirmation.
    expect(confirmsRequote(file, asked[0]!)).toBe(false);
    // Nothing was asked: a yes is not a confirmation.
    expect(confirmsRequote({ ...file, requoteAskedTurnId: undefined }, yes)).toBe(false);
    const stood = [
      asked[0]!,
      turn('t2', 'outbound', 'You supply the panel either way, so your quote stands as it is.'),
    ];
    expect(
      confirmsRequote({ turns: [...stood, yes], requoteAskedTurnId: 't1' } as unknown as CaseFile, yes),
    ).toBe(false);
  });
});

describe('her answer to a pending change (6 Dec 2026, HAO-527)', () => {
  const file = {
    turns: [
      turn('t1', 'inbound', 'Could you also put a mirror up in the bathroom?'),
      turn('t2', 'outbound', 'Shall we add the mirror to your quote?'),
    ],
    requoteAskedTurnId: 't1',
    requoteChange: { added: ['put up a bathroom mirror'], withdrawn: [] },
  } as unknown as CaseFile;
  const answer = turn('t3', 'inbound', 'That would be great thanks');

  it('takes the router reading of her answer, which no word pattern reads', () => {
    const asked = [...file.turns, answer];
    expect(confirmsRequote({ ...file, turns: asked }, answer)).toBe(false);
    expect(confirmsRequote({ ...file, turns: asked }, answer, 'yes')).toBe(true);
  });

  it('lets the change go on a no, even where a pattern would read a yes', () => {
    const yesBut = turn('t3', 'inbound', 'Yes please, actually leave it for now');
    expect(confirmsRequote({ ...file, turns: [...file.turns, yesBut] }, yesBut, 'no')).toBe(false);
  });
});

describe('quoteGoneRefusal', () => {
  it('refuses "on its way" or "within the hour" once her quote has gone', () => {
    const sent = { ref: 'q', status: 'sent' as const };
    expect(
      quoteGoneRefusal(sent, "Your price is on its way. It'll come as a link on here once it's priced up."),
    ).toMatch(/already been sent/);
    expect(quoteGoneRefusal(sent, "We'll have your price over within the hour.")).toMatch(
      /already been sent/,
    );
    expect(quoteGoneRefusal(sent, 'The floor on its own is £140.00.')).toBeNull();
    // Before any quote has gone, the promise is the scoping turn's own to make.
    expect(quoteGoneRefusal({ ref: 'q', status: 'draft' }, "We'll get your price over shortly.")).toBeNull();
  });

  it('refuses saying the price stands while work she added waits for her yes, and says why', () => {
    const waiting = {
      ref: 'q',
      status: 'sent' as const,
      change: 'confirm' as const,
      link: 'update_pending' as const,
    };
    expect(
      quoteGoneRefusal(waiting, "We've noted the mirror, and your price stays exactly as quoted."),
    ).toMatch(/never say their price or quote stands/);
    expect(quoteGoneRefusal(waiting, 'Shall we update your quote to include the mirror?')).toBeNull();
  });

  it('refuses saying a change was re-priced before she has said yes', () => {
    const confirm = { ref: 'q', status: 'sent' as const, change: 'confirm' as const };
    expect(quoteGoneRefusal(confirm, "No problem, we've updated your quote for just the floor.")).toMatch(
      /nothing has been re-priced/,
    );
    expect(quoteGoneRefusal(confirm, 'Just the floor then? Shall we update your quote?')).toBeNull();
  });
});
