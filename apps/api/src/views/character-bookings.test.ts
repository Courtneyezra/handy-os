import { describe, expect, it } from 'vitest';
import { characterBookings, type CharacterBooking } from './character-bookings';

// Intent: HAO-1101 part 3 measures booked share and booked prices after 30 opened links.
describe('character booking measurements', () => {
  it('withholds rates and prices until 30 links open, then summarizes booked prices', () => {
    const quotes: CharacterBooking[] = Array.from({ length: 30 }, (_, index) => ({
      character: 'paintbrush',
      jobId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      title: 'Repair a leaking tap',
      booked: index < 3,
      bookedPricePence: index === 0 ? 12000 : index === 1 ? 18000 : index === 2 ? 30000 : null,
    }));
    const below = characterBookings(quotes.slice(0, 29)).find((row) => row.character === 'paintbrush')!;
    expect(below).toMatchObject({ opened: 29, booked: 3, rate: null, lowestPence: null });
    const atFloor = characterBookings(quotes).find((row) => row.character === 'paintbrush')!;
    expect(atFloor).toMatchObject({
      opened: 30,
      booked: 3,
      rate: 0.1,
      lowestPence: 12000,
      middlePence: 18000,
      highestPence: 30000,
      openedJobs: quotes.map(({ jobId, title }) => ({ jobId, title })),
      bookedJobs: [
        { jobId: '00000000-0000-4000-8000-000000000001', title: 'Repair a leaking tap' },
        { jobId: '00000000-0000-4000-8000-000000000002', title: 'Repair a leaking tap' },
        { jobId: '00000000-0000-4000-8000-000000000003', title: 'Repair a leaking tap' },
      ],
    });
    expect(atFloor.low).toBeCloseTo(0.0346, 3);
    expect(atFloor.high).toBeCloseTo(0.2562, 3);
  });

  it('uses the midpoint for an even number of booked prices and leaves empty prices blank', () => {
    const quotes: CharacterBooking[] = Array.from({ length: 30 }, (_, index) => ({
      character: 'tape_measure',
      jobId: `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      title: 'Fit a shelf',
      booked: index < 2,
      bookedPricePence: index === 0 ? 12000 : index === 1 ? 18000 : null,
    }));
    expect(characterBookings(quotes).find((row) => row.character === 'tape_measure')).toMatchObject({
      middlePence: 15000,
      lowestPence: 12000,
      highestPence: 18000,
    });
    expect(characterBookings(quotes).find((row) => row.character === 'stopcock')).toMatchObject({
      opened: 0,
      booked: 0,
      rate: null,
      lowestPence: null,
      openedJobs: [],
    });
  });
});
