import { describe, expect, it } from 'vitest';
import type { CaseFile, Turn } from '@handy-os/desk';
import { askedToUpdate, confirmsRequote, pendingSettled, pricesAtOnce, requoteConfirmedBy } from './requote';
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

  it('does not read a later "Ok thanks" as a yes to an update asked several messages ago', () => {
    const later = [
      ...asked,
      turn('t3', 'inbound', 'Where do I park for the visit?'),
      turn('t4', 'outbound', 'Anywhere on the street is fine.'),
    ];
    const thanks = turn('t5', 'inbound', 'Ok thanks');
    // Added work is pending, the case the two-day wait is for: only the reply right after the ask can be its yes.
    const file = {
      turns: [...later, thanks],
      requoteAskedTurnId: 't1',
      requoteChange: { added: ['a mirror in the bathroom'] },
    } as unknown as CaseFile;
    expect(confirmsRequote(file, thanks)).toBe(false);
    const right = turn('t3b', 'inbound', 'Ok thanks');
    expect(confirmsRequote({ ...file, turns: [...asked, right] } as unknown as CaseFile, right)).toBe(true);
  });
});

describe('her answer to a pending change (6 Dec 2026, HAO-527)', () => {
  const askedTurns = (ask: string) => [
    turn('t1', 'inbound', 'Could you also put a mirror up in the bathroom?'),
    turn('t2', 'outbound', ask),
  ];
  const pending = (turns: Turn[]) =>
    ({
      turns,
      requoteAskedTurnId: 't1',
      requoteChange: { added: ['put up a bathroom mirror'] },
    }) as unknown as CaseFile;
  const answer = (body: string) => turn('t3', 'inbound', body);

  // The recorded pending change is the ask for added work: the desk's wording is never matched (HAO-536).
  it("takes a yes to added work whatever the desk's words were", () => {
    const yes = answer('Yes please');
    for (const ask of [
      'Do you want the mirror added to your quote?',
      'We can add the mirror to the quote once you send a photo.',
    ]) {
      const file = pending([...askedTurns(ask), yes]);
      expect(askedToUpdate(file, yes)).toBe(true);
      expect(confirmsRequote(file, yes, 'yes')).toBe(true);
    }
  });

  // A change that adds nothing is asked only by the desk's own words, so the pattern decides here.
  it('reads "Shall we add the mirror to your quote?" as the desk asking where the change adds nothing', () => {
    const none = (ask: string) =>
      ({ ...pending(askedTurns(ask)), requoteChange: { added: [] } }) as unknown as CaseFile;
    expect(askedToUpdate(none('Shall we add the mirror to your quote?'), answer('x'))).toBe(true);
    expect(askedToUpdate(none('Shall we update your quote to include the mirror?'), answer('x'))).toBe(true);
    expect(askedToUpdate(none('We can add the mirror once you send a photo.'), answer('x'))).toBe(false);
  });

  it('takes the router reading of her answer, which no word pattern reads', () => {
    const yes = answer('That would be great thanks');
    const file = pending([...askedTurns('Shall we add the mirror to your quote?'), yes]);
    expect(confirmsRequote(file, yes)).toBe(false);
    expect(confirmsRequote(file, yes, 'yes')).toBe(true);
  });

  it('lets the change go on a no that the word patterns would read as a yes', () => {
    const maybe = answer("Perfect, I'll think about it");
    const file = pending([...askedTurns('Shall we update your quote?'), maybe]);
    expect(confirmsRequote(file, maybe)).toBe(true);
    expect(confirmsRequote(file, maybe, 'no')).toBe(false);
  });

  it('never re-prices on the router yes when the desk did not ask', () => {
    const thanks = answer('Great, thanks');
    // A change that adds no work was told as standing unless the desk's words asked.
    const file = {
      ...pending([...askedTurns('Your quote stands as it is, you supply the panel either way.'), thanks]),
      requoteChange: { added: [] },
    } as unknown as CaseFile;
    expect(confirmsRequote(file, thanks, 'yes')).toBe(false);
    expect(askedToUpdate(file, thanks)).toBe(false);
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
      updatePending: true,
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

  // A live run of scenario 139, 6 Dec 2026: the question asked, but named no quote, so neither the
  // reading of her yes nor the conversation check could find it.
  it('refuses a question about the change that does not name her quote', () => {
    const waiting = { ref: 'q', status: 'sent' as const, change: 'confirm' as const, updatePending: true };
    expect(
      quoteGoneRefusal(
        waiting,
        "Your quote doesn't have that in it yet. Shall we update it to include the handle?",
      ),
    ).toBe(
      '"Shall we update it to include the handle?" does not name their quote: ask in so many words whether to update their quote, for example "Shall we update your quote to include it?"',
    );
    expect(
      quoteGoneRefusal(
        waiting,
        "Your quote doesn't have that in it yet. Shall we update your quote to include the handle?",
      ),
    ).toBeNull();
  });
});

// HAO-846 (the captain): added work that is asked for at a price is priced at once, and a pending
// "shall we update?" waits for her yes or no instead of being dropped by her next message.
describe('price at once and the pending question', () => {
  const file = {
    turns: [{ id: 't1', at: '2026-12-09T13:09:00Z' }],
    requoteAskedTurnId: 't1',
  } as unknown as CaseFile;
  const later = (iso: string): Pick<Turn, 'id' | 'at'> => ({ id: 't2', at: iso });

  it('prices at once only the work the customer asked to have priced', () => {
    expect(pricesAtOnce({ added: ['two A-frame signs anchored in grass'], askedPrice: true })).toEqual([
      'two A-frame signs anchored in grass',
    ]);
    expect(pricesAtOnce({ added: ['two signs'] })).toBeNull();
    expect(pricesAtOnce({ askedPrice: true })).toBeNull();
    // Captain 17 Dec 2026 (rules A5, A6): "could you also fit a mirror?" is priced at once; a what-if is not.
    expect(pricesAtOnce({ added: ['fit a mirror'], asksOutright: true })).toEqual(['fit a mirror']);
    expect(pricesAtOnce({ added: ['fit a mirror'], asksOutright: false })).toBeNull();
    expect(pricesAtOnce({ asksOutright: true })).toBeNull();
    expect(pricesAtOnce(undefined)).toBeNull();
  });

  it('keeps the pending question through a message that is neither her yes nor her no', () => {
    const now = new Date('2026-12-09T14:00:00Z');
    expect(pendingSettled(file, later('2026-12-09T13:20:00Z'), undefined, false, now)).toBe(false);
    expect(pendingSettled(file, later('2026-12-09T13:20:00Z'), 'no', false, now)).toBe(true);
    expect(pendingSettled(file, later('2026-12-09T13:20:00Z'), 'yes', true, now)).toBe(true);
  });

  it('lets a question two days old go, and never settles it on the turn that asked it', () => {
    const now = new Date('2026-12-12T00:00:00Z');
    expect(pendingSettled(file, later('2026-12-11T13:08:00Z'), undefined, false, now)).toBe(false);
    expect(pendingSettled(file, later('2026-12-11T13:10:00Z'), undefined, false, now)).toBe(true);
    expect(pendingSettled(file, { id: 't1', at: '2026-12-11T13:11:00Z' }, 'no', false, now)).toBe(false);
  });
});
