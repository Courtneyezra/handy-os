/**
 * The deterministic matchers under the router's reading: each with the cases it must refuse beside
 * the ones it must take, because every one of them is a word that means something else in this
 * trade ("cover the hole", "move the sofa", "book the plumber").
 *
 * The cases are lifted from handyservices-app, where each matcher was tested beside the lane it
 * routes to: `server/comms-v2/scheduling/scheduling-tools.test.ts` (the date belts and help to
 * book), `service/service-tools.test.ts` (a change of details, the area we cover) and
 * `service/customer-record.test.ts` (the invoice question).
 */
import { describe, expect, it } from 'vitest';
import {
  asksAboutInvoice,
  asksAboutOurArea,
  asksToChangeDetails,
  bookingHelpMatch,
  cancellationMatch,
  bookingChangeMatch,
  dateChangeMatch,
  dateQuestionMatch,
  invoiceMoneyQuestion,
} from './lane-matchers';

describe('the belts', () => {
  it.each([
    'Please cancel the booking, if there is no cancellation fee',
    'Please cancel the booking unless there is a fee',
    'Please cancel the booking as long as there is no fee',
    'Please cancel the booking provided there is no fee',
    'Cancel the booking and rebook for Thursday',
    'Cancel the booking and move it to Thursday',
    'Cancel the booking and choose another day',
    'Cancel the booking and do Thursday instead',
  ])('treats qualified cancellations as booking changes: %s', (text) => {
    expect(cancellationMatch(text)).toBeNull();
    expect(bookingChangeMatch(text)).toBeTruthy();
  });

  it('keeps a plain cancellation distinct from a booking change', () => {
    expect(cancellationMatch('Cancel the booking')).toBeTruthy();
    expect(bookingChangeMatch('Cancel the booking')).toBeNull();
    expect(bookingChangeMatch("I don't want to cancel the booking, unless necessary")).toBeNull();
  });

  it.each([
    'Please cancel',
    'Cancel this job',
    'Please cancel the booking. Is there a cancellation fee?',
    'Is there a cancellation fee? Please cancel the booking.',
    'Hi, I need to cancel the booking',
    'Thanks and please cancel my booking',
    "I don't want to cancel the job. Please call it off",
    'Cancel the job',
    'Cancel my booking please',
    'Please cancel the booking',
    'I need to cancel',
    'We want to cancel',
    'I would like to cancel',
    'Call it off',
    'Please call the booking off',
    'Can you cancel the job?',
  ])('recognizes an affirmative cancellation: %s', (text) => {
    expect(cancellationMatch(text)).toBeTruthy();
  });

  it.each([
    "I don't want to cancel the job",
    'I don’t want to cancel the job',
    'I do not want to cancel the booking',
    'I am not asking you to cancel the job',
    'Never cancel the booking',
    'There is no need to cancel the job',
    "Don't call it off",
    'Do not call the booking off',
    'I am not asking you to call it off',
    'Never call it off',
    'No need to call it off',
    'What is the cancellation policy?',
    'Is there a fee if I need to cancel?',
    'How much does it cost to cancel the job?',
    'Has someone cancelled the booking?',
    'What happens if I need to cancel?',
    'I need to cancel if the fee is low',
    'Please cancel if there is no charge',
    'Can you explain how to cancel the booking?',
  ])('rejects cancellation mentions without an affirmative request: %s', (text) => {
    expect(cancellationMatch(text)).toBeNull();
  });

  it('a cancellation matches a booked job called off, never a date change', () => {
    expect(
      cancellationMatch("Sorry, I need to cancel the wardrobe job altogether, I've sold the flat"),
    ).toBeTruthy();
    expect(cancellationMatch("We'll have to call it off, sorry")).toBeTruthy();
    expect(cancellationMatch("We don't need it doing any more")).toBeTruthy();
    expect(cancellationMatch('Can we cancel Tuesday and move it to another day?')).toBeNull();
    expect(cancellationMatch("Don't need the ladder, we've got one")).toBeNull();
    for (const text of [
      "Please don't cancel the booking",
      'Please don’t cancel the booking',
      'Do not call it off',
      'What is your cancellation policy?',
      'What does it cost to cancel?',
      'How does cancellation work?',
    ]) {
      expect(cancellationMatch(text)).toBeNull();
    }
    expect(cancellationMatch('What time is he coming?')).toBeNull();
  });

  it('date_change matches a request to move a booking, and only that', () => {
    expect(dateChangeMatch('Can we move it to the week after?')).toBeTruthy();
    expect(dateChangeMatch('Could we push it back a week')).toBeTruthy();
    expect(dateChangeMatch('Any chance of a different day?')).toBeTruthy();
    expect(dateChangeMatch('I need to reschedule')).toBeTruthy();
    expect(dateChangeMatch('Could we bring it forward?')).toBeTruthy();
    expect(dateChangeMatch('What day is it booked for?')).toBeNull();
    expect(dateChangeMatch('The tap is still dripping')).toBeNull();
    expect(dateChangeMatch('Could you bring it with you?')).toBeNull();
    expect(dateChangeMatch('Can you change it to a chrome tap instead?')).toBeNull();
    expect(dateChangeMatch('Could we swap it for the brushed steel one?')).toBeNull();
    expect(dateChangeMatch('Switch it off at the mains?')).toBeNull();
    expect(dateChangeMatch('Just put it through the letterbox')).toBeNull();
    expect(dateChangeMatch('Can you change the date please')).toBeTruthy();
    expect(dateChangeMatch('I need to shift my appointment')).toBeTruthy();
    // Only the verbs of movement take the job itself: changing the job is the work they want done, not the day.
    expect(dateChangeMatch('Can we change the job to include the bathroom tap?')).toBeNull();
    expect(dateChangeMatch('Could we swap the job for the downstairs one instead?')).toBeNull();
    expect(dateChangeMatch('Can you move the job to next week?')).toBeTruthy();
    expect(dateChangeMatch('Could you push the job back a bit?')).toBeTruthy();
  });
  it('date_question matches an explicit question about dates, never a statement or a passing mention of a booking', () => {
    expect(dateQuestionMatch('When can you come?')).toBeTruthy();
    expect(dateQuestionMatch('when could you come out')).toBeTruthy();
    expect(dateQuestionMatch('What dates do you have?')).toBeTruthy();
    expect(dateQuestionMatch('How soon could you do it?')).toBeTruthy();
    expect(dateQuestionMatch('How long until you can come?')).toBeTruthy();
    expect(dateQuestionMatch('And what time are you arriving Thursday?')).toBeTruthy();
    // A duration question is not a date question: a booking lead time is not how long the job takes.
    expect(dateQuestionMatch('How long will it take?')).toBeNull();
    expect(dateQuestionMatch('I am available Tuesday')).toBeNull();
    expect(dateQuestionMatch('Is the old tap still connected?')).toBeNull();
    expect(dateQuestionMatch('What time works for a call?')).toBeNull();
    // A turn that mentions a booking, or wants the soonest of something else, asks the desk nothing about a date.
    expect(dateQuestionMatch('Do I need to be in for the booking on the day?')).toBeNull();
    expect(
      dateQuestionMatch('Can you fix it? The last lot I booked in for this never showed up.'),
    ).toBeNull();
    expect(dateQuestionMatch('Which is the earliest you would do it for?')).toBeNull();
    expect(dateQuestionMatch('Has the availability of that tap been checked?')).toBeNull();
  });
  it('reads a request for help to book, and not a plain booking statement', () => {
    for (const t of [
      'Can you help me book?',
      "I can't book any dates",
      'How do I book?',
      "the calendar isn't working",
      'could you book it in for me',
      "it isn't showing me any dates",
      "I can't see any dates",
      "it won't let me book",
      "I can't book it online",
      'it isn\u2019t showing me any dates',
      'I can\u2019t see any dates',
    ])
      expect(bookingHelpMatch(t), t).not.toBeNull();
    for (const t of [
      'I booked last week',
      'Please book the plumber',
      'The booking is on Friday',
      "I can't book a day off work until next week",
      'I cannot book time off yet',
    ])
      expect(bookingHelpMatch(t), t).toBeNull();
  });
});

describe('the invoice question', () => {
  it('matches an invoice, receipt or payment question and refuses one an invoice cannot settle', () => {
    expect(asksAboutInvoice('Can I get a receipt for last week?')).toBe(true);
    expect(asksAboutInvoice('Can you fix my tap?')).toBe(false);
    expect(invoiceMoneyQuestion('How much is left to pay on my invoice?')).toBe(true);
    expect(invoiceMoneyQuestion('Did you get my deposit payment?')).toBe(true);
    expect(invoiceMoneyQuestion('Can I get a discount on my invoice?')).toBe(false);
    expect(invoiceMoneyQuestion('I think my invoice is wrong')).toBe(false);
    expect(invoiceMoneyQuestion('How much was the quote? I paid the deposit')).toBe(false);
    expect(invoiceMoneyQuestion('How much for a new shelf?')).toBe(false);
    // An invoice question that also asks a new price stays Ben's: answering the invoice half must not clear the hold on the rest.
    expect(
      invoiceMoneyQuestion(
        'how much do I still owe on my invoice, and how much would it cost to paint the fence too?',
      ),
    ).toBe(false);
    expect(invoiceMoneyQuestion('what do I owe on the invoice and what is your price for a gate')).toBe(
      false,
    );
    expect(invoiceMoneyQuestion('how much do I still owe on my invoice?')).toBe(true);
  });
  it('keeps a haggle, terms of payment or an offered figure on an invoice with Ben', () => {
    expect(invoiceMoneyQuestion('Will you take £60 cash for the invoice balance?')).toBe(false);
    expect(invoiceMoneyQuestion("That's a bit steep for my invoice")).toBe(false);
    expect(invoiceMoneyQuestion("can I pay it in parts, it's for my invoice")).toBe(false);
    expect(invoiceMoneyQuestion('could I pay monthly for the outstanding balance?')).toBe(false);
    expect(invoiceMoneyQuestion('I can do 50 quid towards the invoice')).toBe(false);
  });
});

describe('asksToChangeDetails', () => {
  it('matches a request to change a detail, or an address, email or house move', () => {
    expect(asksToChangeDetails('Please update my address')).toBe(true);
    expect(asksToChangeDetails('my new email is x@example.invalid')).toBe(true);
    expect(asksToChangeDetails("we've moved house")).toBe(true);
    expect(asksToChangeDetails("I've moved to Beeston")).toBe(true);
  });
  it('does not match ordinary use of "moved" that is not a change of home', () => {
    expect(asksToChangeDetails("we've moved the sofa out of the hallway for you")).toBe(false);
    expect(asksToChangeDetails("I've moved my car onto the drive")).toBe(false);
  });
});

describe('asksAboutOurArea', () => {
  it.each([
    'Do cover Nottingham?',
    'Do you cover Nottingham?',
    'do you cover nottingham',
    'Which areas do you cover?',
    'what area do u cover',
    'Do you work in Derby?',
    'do you come out to Arnold?',
    'Are you able to travel to Derby?',
    'How far do you travel?',
    'Is Beeston in your area?',
    'Is West Bridgford within your service area?',
    'Do you cover NG5?',
    'do you cover the NG7 area',
    'Do you cover my area? NG9 2AB',
    'do you go as far as Mansfield',
    'Could you come out to Long Eaton next week?',
    'Are you local to Carlton?',
    'Where are you based?',
    'Is that too far for you?',
    'Dripping kitchen tap. And do you cover Nottingham?',
    'Do you cover Nottingham, and can you fix a leaking tap?',
    'Do you travel to Derby?',
    'Would you be able to come to Beeston?',
    'Are you covering Beeston?',
    'r u covering Hucknall',
    'Does your area include Beeston?',
    'Is Stapleford somewhere you cover?',
    'Are you anywhere near Beeston?',
    'hi, do you do jobs in Beeston?',
    'Can you do work in Hucknall?',
    'Do you cover south Nottingham?',
    'Do you cover all of Nottingham?',
    'Do you cover the whole of Nottingham?',
    'Do you cover out towards Ilkeston?',
    'Are you able to cover Beeston? need a tap fixed',
    'do you cover beeston as well? shelves need putting up',
    'Do you cover beeston too? leaking tap',
    "We're in Stapleford - do you cover that far out?",
    'do you guys come out this far?',
    'Hi, whereabouts do you cover?',
    'whereabouts do u cover',
    'Whereabouts are you based?',
    'whereabouts do you guys work?',
    'Whereabouts can you come out to?',
    'where do you cover?',
  ])('matches a coverage question: %s', (text) => {
    expect(asksAboutOurArea(text)).toBe(true);
  });
  it.each([
    'Do you cover the cost of materials?',
    'does that cover the cost',
    'do you cover parts and labour?',
    'Does the price cover VAT?',
    'Can you cover the hole in the wall?',
    'the cover plate on the socket is cracked',
    'I want to cover up the tiles in the bathroom',
    'the area around the sink is mouldy',
    'NG9 2AB',
    'I live in Nottingham, the tap is leaking',
    'Can you come to mine on Tuesday?',
    'can you come out to fix the gutter',
    'Do you work in the evenings?',
    'do you cover plumbing?',
    'do you service boilers',
    'Is that your area of expertise?',
    'We have a dust cover over the sofa, can you work around it?',
    'Are you insured?',
    'Do you cover Saturdays?',
    'do you work in December?',
    'Could you come out to Monday?',
    'Can you come to assess?',
    'Could you come to help?',
    'can you come to check',
    'Can you come to measure?',
    'could you come to price',
    'can you come to estimate?',
    'Does that cover all of the costs?',
    'do you cover all of it?',
    'Do you travel to fix things?',
    'Are you still covering the cost?',
    'are you covering it',
    'Can you do work in bathrooms?',
    'do you do jobs in the evenings',
    'Do you do jobs in December?',
    'Would you be able to come to fix it?',
    'do you cover south facing walls',
    'Are you anywhere near finished?',
    'Is there anywhere you go for parts?',
    'are you able to cover the cost?',
    'Are you able to cover up the pipes too?',
    'do you cover plastering too?',
    'do you cover skirting as well as the doors?',
    'Would you go that far as to replace it?',
    "the crack didn't go that far",
    'whereabouts are you?',
    'Whereabouts do you want the old radiator left?',
    'whereabouts do you go for parts?',
    'Whereabouts is the stopcock usually?',
    'where do you need me to be?',
  ])('does not match: %s', (text) => {
    expect(asksAboutOurArea(text)).toBe(false);
  });
});
