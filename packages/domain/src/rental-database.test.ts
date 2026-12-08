/**
 * The rental database's questions Handy answers for a home (HAO-765 piece 1; Schedule 3 of the
 * Private Rented Sector Database Regulations 2026): the gas safety record's issue date, or that there
 * is no gas supply, never a date nobody typed in.
 */
import { describe, expect, it } from 'vitest';
import { rentalAnswers, rentalDate, type RentalHome } from './rental-database';

const home: RentalHome = {
  address: '14 Test Road, Beeston, NG9 2AB',
  dwellingType: null,
  bedrooms: null,
  noGas: false,
  let: true,
  papers: [],
};
const answerOf = (given: RentalHome, id: string) => rentalAnswers(given).find((row) => row.id === id)!;

describe('the rental database answers', () => {
  it('reads a date as the day it was typed in', () => {
    expect(rentalDate('2027-02-15')).toBe('15 February 2027');
  });

  it('answers the gas question with the issue date, not the date the paper runs out', () => {
    const gas = {
      kind: 'gas_safety' as const,
      dueOn: '2027-03-15',
      issuedOn: '2026-03-16',
      reference: null,
      givenToTenant: null,
    };
    expect(answerOf({ ...home, papers: [gas] }, 'gas')).toMatchObject({
      answer: '16 March 2026',
      source: 'Gas safety record',
      missing: null,
    });
  });

  it('answers no gas supply for a home that has none, and asks for the issue date when a record has none', () => {
    expect(answerOf({ ...home, noGas: true }, 'gas').answer).toBe('No gas supply');
    const undated = {
      kind: 'gas_safety' as const,
      dueOn: '2027-03-15',
      issuedOn: null,
      reference: null,
      givenToTenant: null,
    };
    expect(answerOf({ ...home, papers: [undated] }, 'gas')).toMatchObject({
      answer: null,
      missing: 'Add the issue date printed on the gas safety record.',
    });
    expect(answerOf(home, 'gas').missing).toBe(
      'Add the gas safety record, or say the home has no gas supply.',
    );
  });

  it('gives the licence number alone, naming when it runs out as its source', () => {
    const licence = {
      kind: 'licence' as const,
      dueOn: '2031-05-04',
      issuedOn: null,
      reference: 'LIC/42',
      givenToTenant: null,
    };
    expect(answerOf({ ...home, papers: [licence] }, 'licence')).toMatchObject({
      answer: 'LIC/42',
      source: 'Council licence, runs out 4 May 2031',
    });
  });

  it('answers whether the tenant was given the energy certificate only once the landlord said', () => {
    const energy = {
      kind: 'energy' as const,
      dueOn: '2034-01-09',
      issuedOn: null,
      reference: null,
      givenToTenant: false,
    };
    expect(answerOf({ ...home, papers: [energy] }, 'epc_given').answer).toBe('No');
    expect(
      answerOf({ ...home, papers: [{ ...energy, givenToTenant: null }] }, 'epc_given').answer,
    ).toBeNull();
  });
});
