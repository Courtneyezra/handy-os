import { describe, expect, it } from 'vitest';
import { arrivalWords, visitArrivalWords } from './notices';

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

// Intent (approved plan for evening booking): the booking confirmation, the reminder and running
// late name an evening visit's arrival as "between 6pm and 9pm".
describe('arrivalWords', () => {
  it('names an evening visit between 6pm and 9pm', () => {
    expect(arrivalWords('evening')).toBe('between 6pm and 9pm');
  });

  it('moves the whole evening window when the handyman is running late', () => {
    expect(arrivalWords('evening', 30)).toBe('between 6.30pm and 9.30pm');
  });

  it('keeps naming a morning visit as before', () => {
    expect(arrivalWords('am')).toBe('between 9am and 1pm');
  });
});

// Intent (the evening plan): a visit in an evening is told as 6pm to 9pm, even when it was first
// booked as a daytime Priority visit and later moved into the evening.
describe('visitArrivalWords for an evening', () => {
  it('reads between 6pm and 9pm whatever the visit was first told, and later when running late', () => {
    expect(visitArrivalWords({ slot: 'evening', arrival: { kind: 'day' } })).toBe('between 6pm and 9pm');
    expect(visitArrivalWords({ slot: 'evening', arrival: { kind: 'part' } })).toBe('between 6pm and 9pm');
    expect(visitArrivalWords({ slot: 'evening', arrival: { kind: 'day' } }, 30)).toBe(
      'between 6.30pm and 9.30pm',
    );
  });
});
