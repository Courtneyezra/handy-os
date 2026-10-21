import { describe, expect, it } from 'vitest';
import { restrictedScopeReview } from './requests';

describe('restrictedScopeReview with contact details', () => {
  it.each([
    'Please update the quote for the blind fitting with my new phone number.',
    'Please change the job for the second door to my new email address: sam@example.invalid.',
    'Please correct the booking with my new name: Sam Rivers.',
    'The mobile number on the job has changed to +447700900123.',
    'Please update the quote with my new phone number.',
    'Please update the quote with my new phone number, 07700 900123.',
    'Update the quote with my new mobile number please',
    'Can you update the quote with my new email address?',
    'Please change the quote to my new email, sam@example.invalid.',
    'Please amend the quote with my new name.',
    'Please update my phone number on the quote.',
    'The phone number on the quote is wrong, it is +447700900123.',
    'The name on the quote is incorrect. It should be Sam Rivers.',
    'Update the quote with my contact details: +441632960001.',
    'Please revise the job with my new phone number',
    'Actually please update the quote with my new phone number.',
    'Instead, please update the quote for the blind fitting with my new phone number.',
    'Actually: the phone number on the quote is wrong, it is +447700900123.',
    'Please update the quote with my new name, Sam Rivers.',
    "Please update the quote with my new name: Sam O'Connor.",
    'Please update the quote with my new name: élise martin-durand.',
    'The name on the quote is incorrect: sam o’connor.',
    "Please update the quote with my new name, sam o'connor.",
    'The name on the quote is wrong, it is élise martin-durand.',
  ])('leaves the quoted work unchanged: %s', (text) => {
    expect(restrictedScopeReview(text)).toBeNull();
  });

  it.each([
    ['Please update the quote to include a second door and my new phone number.', 'explicit'],
    ['Please change the job to include another socket and my new email address.', 'explicit'],
    ['Please revise the quote with my new phone number and a second door.', 'explicit'],
    ['The phone number on the quote is wrong and the wall is tiled, not plaster.', 'uncertain'],
    ['Please update the quote with the correct number: 2.', 'explicit'],
    ['Please revise the job with my new number', 'explicit'],
    ['Please update the quote with my new phone number, and add a second blind.', 'explicit'],
    ['Instead, please update the quote with my new phone number, add a second door.', 'explicit'],
    ['The phone number on the quote is wrong, and the wall is tiled, not plaster.', 'uncertain'],
    ["Please update the quote with my new name: sam o'connor and add a door.", 'explicit'],
    ["Please update the quote with my new name, sam o'connor, and add a door.", 'explicit'],
    ['Please update the quote with my new name: add a door.', 'explicit'],
    ['Please update the quote.', 'explicit'],
    ['Please update the quote with two blinds instead of one.', 'explicit'],
    ['Please update the quote with my new phone number and add a second blind.', 'explicit'],
    ['Please update the quote with my new phone number and remove the tap.', 'explicit'],
    ['Please update the quote with my new phone number and cancel the job.', 'explicit'],
    ['My phone number has changed. Please remove the blind fitting from the quote.', 'explicit'],
    ['Please cancel the job and email me.', 'explicit'],
    ['Please update the quote and my phone number, the wall is tiled, not plaster.', 'explicit'],
    ['I gave the wrong measurements, my new number is 07700 900123.', 'uncertain'],
  ] as const)('still treats a change to the work as one: %s', (text, outcome) => {
    expect(restrictedScopeReview(text)).toBe(outcome);
  });
});
