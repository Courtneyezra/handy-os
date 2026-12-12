import { describe, expect, it } from 'vitest';
import { visitArrivalWords } from './notices';

// Intent: the captain's complaint that a customer who picked no time was told "9am".
describe('what a visit tells the customer of the time', () => {
  it('names the part of the day she picked', () => {
    expect(visitArrivalWords({ slot: 'am', arrival: { kind: 'part' } })).toBe('between 9am and 1pm');
    expect(visitArrivalWords({ slot: 'full_day', arrival: { kind: 'part' } })).toBe('from 9am');
  });

  it('names no hour when she picked none, whichever part the diary gave', () => {
    for (const slot of ['am', 'pm', 'full_day'] as const)
      expect(visitArrivalWords({ slot, arrival: { kind: 'day' } })).toBe('sometime during the day');
    expect(visitArrivalWords({ slot: 'am', arrival: { kind: 'day' } }, 30)).toBe('later today');
  });

  it('names the two hours she paid for, moved when he runs late', () => {
    const arrival = { kind: 'window', start: '10:00' } as const;
    expect(visitArrivalWords({ slot: 'am', arrival })).toBe('between 10am and 12pm');
    expect(visitArrivalWords({ slot: 'am', arrival }, 45)).toBe('between 10.45am and 12.45pm');
  });
});
