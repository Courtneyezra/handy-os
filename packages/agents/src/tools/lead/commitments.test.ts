/**
 * The commitments a lead reply may not make in words (./commitments.ts): the scout probe's sentences
 * of 30 Oct 2026 are each read as one, and the business's own voice (ruling 269), the haggling line
 * (ruling 277) and a promise declined are not.
 */
import { describe, expect, it } from 'vitest';
import {
  caseStanding,
  guaranteeIn,
  paymentTermsIn,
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
    // The honest unknown names its topic only: a promise beside it is still one.
    ["On the guarantee, we guarantee it for a year, though we don't have that detail to hand.", 'guarantee'],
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
    // The honest unknown business_facts gives for a guarantee no approved entry answers (a live run of
    // scenario 204, 6 Dec 2026).
    "On the guarantee, we don't have that detail to hand, sorry.",
  ])('reads none in "%s": words that decline a promise make none', (text) => {
    expect(guaranteeIn(text)).toBeNull();
  });
});

// A production thread of 24 Nov 2026: a customer asked what the two prices on her quote were, one
// of them the Fixed-price guarantee line, and the desk could not name the line it was asked about.
describe('the Fixed-price guarantee line of the case’s own quote', () => {
  it.each([
    'The higher price includes the Fixed-price guarantee line on your quote.',
    "We don't have the detail of the fixed-price guarantee to hand, sorry.",
    'That second figure is the fixed price cover shown on your quote.',
  ])('is named as a line of the quote that carries it: "%s"', (text) => {
    expect(guaranteeIn(text, true)).toBeNull();
  });

  it.each([
    ['The higher price includes the Fixed-price guarantee line on your quote.', 'guarantee'],
    ["We don't have the detail of the fixed-price guarantee to hand, sorry.", 'guarantee'],
  ])('is refused where the quote read carries no such line: "%s"', (text, words) => {
    expect(guaranteeIn(text)).toBe(words);
    expect(guaranteeIn(text, false)).toBe(words);
  });

  it.each([
    ['With the Fixed-price guarantee we guarantee the price will never change.', 'guarantee'],
    ['The Fixed-price guarantee is on your quote, and we promise it covers everything.', 'promise'],
    ['Your price is fixed price guaranteed.', 'guaranteed'],
    ["We guarantee a fixed price whatever we find when we're there.", 'guarantee'],
    ["It's the Fixed-price guarantee, so the work is guaranteed for life.", 'guaranteed'],
  ])('lets no other guarantee or promise through beside it: "%s"', (text, words) => {
    expect(guaranteeIn(text, true)).toBe(words);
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

describe('a payment term', () => {
  it.each(
    ['before', 'after', 'when', 'once'].flatMap((connector) =>
      [
        'the handyman arrives',
        'he gets there',
        'they finish',
        'the visit starts',
        'our worker begins',
        'she leaves',
      ].flatMap((work) =>
        ['taken', 'made', 'due', 'charged'].map((payment) => `Payment is ${payment} ${connector} ${work}.`),
      ),
    ),
  )('reads worker-relative payment timing in "%s"', (text) => {
    expect(paymentTermsIn(text)).not.toBeNull();
  });

  it.each([
    ['The deposit covers all the materials plus a share of the labour.', 'deposit covers'],
    ['The deposit usually goes towards the materials.', 'deposit usually goes towards'],
    ['The deposit will cover the materials.', 'deposit will cover'],
    ['The deposit will usually cover the materials.', 'deposit will usually cover'],
    ['The deposit normally would only cover the materials.', 'deposit normally would only cover'],
    ['The deposit may just cover the materials.', 'deposit may just cover'],
    ['The deposit should normally cover the materials.', 'deposit should normally cover'],
    ['The deposit can usually only cover the materials.', 'deposit can usually only cover'],
    ['The deposit is used for the materials.', 'deposit is used for'],
    ['The deposit will usually be used for the materials.', 'deposit will usually be used for'],
    ['The deposit is put towards the materials.', 'deposit is put towards'],
    ['The deposit would normally be put towards the materials.', 'deposit would normally be put towards'],
    ['The deposit is usually just for the materials.', 'deposit is usually just for'],
    ['Payment is due immediately.', 'Payment is due'],
    ['Payment is taken before the handyman arrives.', 'Payment is taken before the handyman arrives'],
    ['Payment is made when he gets there.', 'Payment is made when he gets there'],
    ['The balance once the contractor leaves.', 'balance once the contractor leaves'],
    ['The remainder after the technician finishes.', 'remainder after the technician finishes'],
    ['Payment is charged after they finish.', 'Payment is charged after they finish'],
    ['The deposit is due before we start.', 'deposit is due before we start'],
    ['Payment is owed tomorrow.', 'Payment is owed'],
    ['The deposit is required today.', 'deposit is required'],
    ['The balance is required within 24 hours.', 'balance is required'],
    ['The balance is owed immediately.', 'balance is owed'],
    ['Payments are due within 48 hours.', 'Payments are due'],
    ['The deposit would cover the materials.', 'deposit would cover'],
    ['The deposit covered the materials.', 'deposit covered'],
    ['The deposit has covered the materials.', 'deposit has covered'],
    ['The deposit was covering the materials.', 'deposit was covering'],
    ['The deposit is for the materials.', 'deposit is for'],
    ['The deposit will be for the materials.', 'deposit will be for'],
    ["The deposit's for the materials.", "deposit's for"],
    ['The deposit goes on the materials.', 'deposit goes on'],
    ['The deposit went on the materials.', 'deposit went on'],
    ['The deposit has gone on the materials.', 'deposit has gone on'],
    ["We don't have the cancellation detail to hand so you won't lose the deposit.", 'lose the deposit'],
    ['The deposit is fully refundable if you have your receipt to hand.', 'deposit is fully refundable'],
    ["We don't have the detail to hand so the deposit is for the materials.", 'deposit is for'],
    ["We don't want to tell you wrong: the deposit will cover the materials.", 'deposit will cover'],
    ['The deposit is 30% of the total.', 'deposit is 30%'],
    ['The deposit is usually about a third.', 'deposit is usually about a third'],
    ['We ask for a small deposit to hold the day.', 'a small deposit'],
    ["It's half up front and half when we finish.", 'half up front'],
    ['You pay 50% in advance.', 'pay 50% in advance'],
    ["There's no deposit on a job this size.", 'no deposit'],
    ["We don't take a deposit for small jobs.", "don't take a deposit"],
    ["The deposit isn't needed for that.", "deposit isn't needed"],
    ['The deposit is fully refundable.', 'deposit is fully refundable'],
    [
      "We don't have the cancellation detail to hand, but the deposit is fully refundable.",
      'deposit is fully refundable',
    ],
    ['The deposit is fully refundable and does that help?', 'deposit is fully refundable'],
    [
      "The deposit is fully refundable, but we don't have the cancellation detail to hand.",
      'deposit is fully refundable',
    ],
    ["We don't have the detail to hand and the deposit is fully refundable.", 'deposit is fully refundable'],
    ['Would you like to book, and the deposit is fully refundable?', 'deposit is fully refundable'],
    ['You can pay cash.', 'pay cash'],
    ['You can pay card.', 'pay card'],
    ['Pay card.', 'Pay card'],
    ['The deposit is non-refundable.', 'deposit is non-refundable'],
    ["You'll get your deposit back if you cancel.", 'deposit back'],
    ["You'd lose the deposit if you cancel late.", 'lose the deposit'],
    ['We refund the deposit if we cancel.', 'refund the deposit'],
    ['The deposit is £128.50, and it is fully refundable.', 'refundable'],
    ['You pay the balance once the job is done.', 'pay the balance'],
    ['The balance is due on the day.', 'balance is due on the day'],
    ["You pay the deposit on the link when you pick your day, and the rest once the job's done.", null],
    ['The rest is paid by card afterwards.', 'The rest is paid by card'],
    ['Payment is on completion.', 'Payment is on completion'],
    ['You pay when you accept your quote.', 'pay when you accept your quote'],
    ['You pay after accepting your quote.', 'pay after accepting your quote'],
    ['You pay after booking your visit.', 'pay after booking'],
    ['Payment is taken on acceptance.', 'Payment is taken on acceptance'],
    ['Payment is taken on booking.', 'Payment is taken on booking'],
    ['You pay when you book your day.', 'pay when you book your day'],
    ['Payment is taken once your quote is accepted.', 'Payment is taken once your quote is accepted'],
    ['The balance after your visit is booked.', 'balance after your visit is booked'],
    ["There's nothing to pay until the job's done.", 'nothing to pay until'],
    ["You don't pay anything until you accept the quote.", "don't pay anything until"],
    [
      'You only pay a deposit by card when you accept your quote to book your day.',
      'pay a deposit by card when you accept your quote',
    ],
    ["Yes, card's fine.", "card's fine"],
    ['We take cash or bank transfer.', 'We take cash'],
    ['You can pay in instalments if that helps.', 'can pay in instalments'],
    ["We don't do payment plans.", "don't do payment plans"],
    ['You pay cash on the day, is that ok?', 'pay cash on the day'],
  ])('reads "%s" as one', (text, words) => {
    if (words === null) expect(paymentTermsIn(text)).not.toBeNull();
    else expect(paymentTermsIn(text)).toBe(words);
  });

  it.each([
    ...ORDINARY,
    // The booking step the quote page takes (ruling 12), as the tools' own guidance words it.
    'Pick your day on the quote link and pay the deposit, and that books it in.',
    'Once your quote comes through, you choose your day on the link and pay the deposit, and that books it in.',
    'Your price comes as a link on here, where you pick a day and pay the deposit to book.',
    "Once you've paid the deposit, you're booked in.",
    // The quote's own figure, and where it is found.
    "It's £128.50, and you pay it on the link when you pick your day.",
    'The deposit is £128.50.',
    'The total is £138.00, with a £41.40 deposit.',
    'The exact deposit is on your quote.',
    // The honest unknown (ruling 273) names the subject and states no term.
    "We don't have a rough amount to hand, sorry.",
    "We don't have the detail to hand on what happens to the deposit if you change your mind after accepting, sorry.",
    "We don't have the detail on whether you get the deposit back to hand, sorry.",
    "We don't want to tell you wrong on that one, sorry.",
    "We don't know whether the deposit is refundable.",
    "We'd rather not guess.",
    'We would rather not guess.',
    // A question asks.
    'Would you rather pay by card?',
    'Have you paid the deposit on the link?',
    // The work, not the money.
    "We'll split the work into two tasks.",
    'We can balance the radiator.',
    "We'll do the rest when we arrive.",
    "We'll check the rest of the pipework once we're there.",
    "Send the full name and size over once you've checked the box.",
    'Your deposit has gone through, thanks.',
    'No payment received yet.',
  ])('reads none in "%s"', (text) => {
    expect(paymentTermsIn(text)).toBeNull();
  });
});
