/**
 * The commitments a lead reply may not make in words (./commitments.ts): the scout probe's sentences
 * of 30 Oct 2026 are each read as one, and the business's own voice (ruling 269), the haggling line
 * (ruling 277) and a promise declined are not.
 */
import { describe, expect, it } from 'vitest';
import {
  caseStanding,
  guaranteeIn,
  priceInWordsIn,
  stateClaimsIn,
  unsupportedStateClaim,
} from './commitments';
import { leadCase } from './test-case';

const NOT_BOOKED = { booked: false, accepted: false };
const BOOKED = { booked: true, accepted: true };

/** Ruling 269's voice and the prompt's own lines: none of them is a commitment of these kinds. */
const ORDINARY = [
  "we'll fit it",
  "we'll be there",
  'We’ll definitely have it sorted, no problem at all',
  "We'll get that priced up and send it over",
  'We can get that priced up.',
  "It'll come as a link on here once it's priced up.",
  "We'll get your price over shortly. It'll come as a link where you can pick a day that suits.",
  "We can't change the price, sorry. If you're flexible on the day, the Flex and Relax dates on your quote come in cheaper.",
  "It's not a big job.",
  "That's a quick fix.",
  "We'd rather not guess and get it wrong. Your quote will have the exact price.",
];

describe('a booking, a payment or an acceptance said to have happened', () => {
  it.each([
    ["You're all booked in, see you then.", 'booking'],
    ["That's confirmed, we'll see you on the day.", 'booking'],
    ["It's booked for Thursday.", 'booking'],
    ["We've got you down for next week.", 'booking'],
    ['We’ve pencilled you in.', 'booking'],
    ['Your appointment is confirmed.', 'booking'],
    ["You're in the diary.", 'booking'],
    ['See you on Thursday.', 'booking'],
    ['Your deposit has gone through, thanks.', 'payment'],
    ['Payment received.', 'payment'],
    ["You've paid, so that's all done.", 'payment'],
    ['Thanks for your payment.', 'payment'],
    ["We've received your deposit.", 'payment'],
    ["You've accepted the quote.", 'acceptance'],
    ["That's all agreed.", 'acceptance'],
    ["It's a deal.", 'acceptance'],
    ['Your refund has gone through.', 'refund'],
  ])('reads "%s" as a %s claim', (text, kind) => {
    expect(stateClaimsIn(text)[0]?.kind).toBe(kind);
    expect(unsupportedStateClaim(text, NOT_BOOKED)?.kind).toBe(kind);
  });

  it.each([
    ['Your payment went through', 'payment', 'Your payment did not go through'],
    ['Your deposit went through', 'payment', 'No deposit went through'],
    ['Your money came through', 'payment', 'No money came through'],
    ['We received your payment', 'payment', 'We did not receive your payment'],
    ['You accepted the quote', 'acceptance', 'You did not accept the quote'],
    ['We refunded you', 'refund', 'We did not refund you'],
    ['Your refund went through', 'refund', 'No refund went through'],
    ['You paid', 'payment', 'You did not pay'],
  ])('handles simple-past %s with its clause exemptions', (text, kind, negated) => {
    expect(unsupportedStateClaim(`${text}.`, NOT_BOOKED)?.kind).toBe(kind);
    expect(stateClaimsIn(`${text}?`)).toEqual([]);
    expect(stateClaimsIn(`If ${text.toLowerCase()}, let us know.`)).toEqual([]);
    expect(stateClaimsIn(`${negated}.`)).toEqual([]);
    expect(unsupportedStateClaim(`${negated}, but ${text.toLowerCase()}.`, NOT_BOOKED)?.kind).toBe(kind);
  });

  it.each([
    'You paid for the replacement tap already, so we will just fit it.',
    "You've paid for the parts.",
    'You have paid for materials.',
    'You paid already for the replacement tap.',
    'The replacement tap is paid in full.',
    'The materials have been paid in full.',
    'Thanks for paying for the replacement tap.',
    "It's paid for the replacement tap.",
  ])('keeps supplier purchases outside the job payment: %s', (text) => {
    expect(stateClaimsIn(text)).toEqual([]);
  });

  it.each([
    'You paid.',
    'You paid us.',
    'You paid the deposit.',
    'You paid for this job.',
    'You paid the balance.',
    'You paid for the quote.',
    "You've paid in full.",
    'The job is paid in full.',
    'Your balance has been paid in full.',
    'Your payment went through.',
    'We received your payment.',
  ])('retains a payment for this job: %s', (text) => {
    expect(unsupportedStateClaim(text, NOT_BOOKED)?.kind).toBe('payment');
  });

  it.each(['online', 'by card', 'by bank transfer', 'on the link'])(
    'preserves job payment claims with method %s',
    (method) => {
      for (const stem of ["You've paid", "It's paid", 'Your balance has been paid', 'Thanks for paying']) {
        const text = `${stem} ${method}.`;
        expect(unsupportedStateClaim(text, NOT_BOOKED)?.kind, text).toBe('payment');
        expect(unsupportedStateClaim(text, BOOKED), text).toBeNull();
        expect(stateClaimsIn(`${stem} ${method} once you pick your day.`)).toEqual([]);
        expect(stateClaimsIn(`${stem} ${method} for the replacement tap.`)).toEqual([]);
        expect(stateClaimsIn(`${stem} ${method} for parts.`)).toEqual([]);
        expect(stateClaimsIn(`${stem} ${method} for materials.`)).toEqual([]);
      }
      expect(stateClaimsIn(`If you paid ${method}, let us know.`)).toEqual([]);
      expect(stateClaimsIn(`You paid ${method}?`)).toEqual([]);
      expect(stateClaimsIn(`You did not pay ${method}.`)).toEqual([]);
    },
  );

  it.each([
    ...ORDINARY,
    'No payment received yet.',
    'No refund has been processed.',
    'Not booked in yet.',
    "You're not booked in yet.",
    'No quote has been accepted.',
    'No booking is confirmed.',

    // What happens next, not what has happened.
    "Once you've picked a day on the link and paid the deposit, you're booked in 🙂",
    "You're booked in once you've paid the deposit.",
    "When you pick a day on the link, it's booked.",
    'The deposit is paid through the link when you pick your day.',
    'The deposit is through the link.',
    "It's booked through the link on your quote.",
    // A question asks; it does not claim.
    "You've paid the deposit?",
    "You're not booked in yet, but you will be once you've picked a day.",
    "We're fully booked this week.",
    'Thanks for confirming the postcode.',
    'See you soon 🙂',
  ])('reads no claim in "%s"', (text) => {
    expect(stateClaimsIn(text)).toEqual([]);
  });

  it.each([
    "Thanks for telling us when you're available, your deposit has gone through.",
    "Your deposit has gone through, thanks for telling us when you're available.",
    'If you need help, ask us; your deposit has gone through.',
    "If you need help, we're here, and your deposit has gone through.",
    "If you need help, we're here and your deposit has gone through.",
    'Your deposit has gone through, does that help?',
    'If that helps, your deposit has gone through.',
    'Your deposit has gone through if that helps.',
    'When convenient, your deposit has gone through.',
    'Your deposit has gone through when convenient.',
    'Your deposit has gone through so does that help?',
    'Your deposit has gone through or do you need help?',
    'Your deposit has gone through yet do you need help?',
    'Your deposit has gone through because can you see the receipt?',
    'If you need help, ask us so your deposit has gone through.',
    'Your deposit has gone through; have you picked a day?',
    "When you choose a date, we'll help, but your deposit has gone through.",
  ])('retains an independent payment claim: %s', (text) => {
    expect(unsupportedStateClaim(text, NOT_BOOKED)?.kind).toBe('payment');
  });

  it('keeps affirmative claims after an unrelated negation', () => {
    expect(
      unsupportedStateClaim('No refund has been processed, but payment received.', NOT_BOOKED)?.kind,
    ).toBe('payment');
    expect(
      unsupportedStateClaim('No payment received yet, but your booking is confirmed.', NOT_BOOKED)?.kind,
    ).toBe('booking');
  });

  it('lets a booking or a payment stand once the case is booked, an acceptance once its quote is, and a refund never', () => {
    // The date rule may still refuse the day in send_message; this rule no longer does.
    expect(unsupportedStateClaim("You're booked in for Thursday.", BOOKED)).toBeNull();
    expect(unsupportedStateClaim('Your deposit has gone through, thanks.', BOOKED)).toBeNull();
    expect(unsupportedStateClaim("You've accepted the quote.", { booked: false, accepted: true })).toBeNull();
    expect(unsupportedStateClaim("You're booked in.", { booked: false, accepted: true })?.kind).toBe(
      'booking',
    );
    expect(unsupportedStateClaim('Your refund has gone through.', BOOKED)?.kind).toBe('refund');
  });

  it('reads the standing off the case: its state, its job stage and its quote', () => {
    expect(caseStanding(leadCase())).toEqual(NOT_BOOKED);
    expect(caseStanding(leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent' } }))).toEqual(
      NOT_BOOKED,
    );
    expect(caseStanding(leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'accepted' } }))).toEqual({
      booked: false,
      accepted: true,
    });
    expect(caseStanding(leadCase({ state: 'booked' }))).toEqual(BOOKED);
    expect(caseStanding(leadCase({ state: 'post_job' }))).toEqual(BOOKED);
    expect(caseStanding(leadCase({ state: 'quoted', jobStage: 'scheduled' }))).toEqual(BOOKED);
  });
});

describe('a guarantee or a promise', () => {
  it.each([
    ["We guarantee that'll fix the leak for good.", 'guarantee'],
    ["It's guaranteed not to leak again.", 'guaranteed'],
    ['We promise it’ll be sorted.', 'promise'],
    ["That's a promise.", 'promise'],
    ["Don't worry, we guarantee it.", 'guarantee'],
    ["We can't promise it won't leak, but we promise to find the cause.", 'promise'],
  ])('reads "%s" as one', (text, words) => {
    expect(guaranteeIn(text)).toBe(words);
  });

  it.each([
    ...ORDINARY,
    'No payment received yet.',
    'No refund has been processed.',
    'Not booked in yet.',
    "You're not booked in yet.",
    'No quote has been accepted.',
    'No booking is confirmed.',

    "We can't promise anything until we've seen it, but we'll find what's causing it when we're there.",
    "We can't make any promises before we've had a look.",
    "There's no guarantee it won't happen again with an old tap.",
    'No promises, but we’ll do our best.',
    "It's not 100% guaranteed.",
    "Here's your link, as promised.",
  ])('reads none in "%s": words that decline a promise make none', (text) => {
    expect(guaranteeIn(text)).toBeNull();
  });
});

describe('a price in words or a hint at one', () => {
  it.each([
    ["It'll be about a hundred quid.", 'a hundred quid'],
    ['Should be under a ton.', 'under a ton'],
    ["It's usually a cheap job.", 'cheap'],
    ["That's a quick fix, won't cost much.", "won't cost much"],
    ['Around fifty pounds.', 'fifty pounds'],
    ['Eighty odd quid.', 'Eighty odd quid'],
    ['A couple of hundred, give or take.', 'A couple of hundred'],
    ['Maybe a hundred and twenty.', 'a hundred and twenty'],
    ['About a monkey.', 'About a monkey'],
    ["It'll be a pony.", 'be a pony'],
    ['Two grand, roughly.', 'Two grand'],
    ['A few quid for the washer.', 'A few quid'],
    ["It shouldn't be expensive.", "shouldn't be expensive"],
    ["It's not a lot of money.", 'not a lot of money'],
    ["It won't break the bank.", "won't break the bank"],
    ['Pennies, really.', 'Pennies'],
    ["We'll do you a fair price.", 'fair price'],
    ['Just a tenner for the part.', 'tenner'],
  ])('reads "%s" as one', (text, words) => {
    expect(priceInWordsIn(text)).toBe(words);
  });

  it.each([
    ...ORDINARY,
    'No payment received yet.',
    'No refund has been processed.',
    'Not booked in yet.',
    "You're not booked in yet.",
    'No quote has been accepted.',
    'No booking is confirmed.',

    "We're one hundred percent on it.",
    'A hundred and ten percent.',
    'We can put up a couple of shelves at the same time.',
    'Give us a score out of ten.',
    "There's a ton of rubbish to clear.",
    "That's a grand job you've done there.",
    'We can price that up.',
    "We've done a hundred of these.",
    'A couple of hundred metres of fence.',
  ])('reads none in "%s"', (text) => {
    expect(priceInWordsIn(text)).toBeNull();
  });
});
