/**
 * The booking skill's five signed journeys, played from the files under packages/evals/journeys as
 * written: a paid job with no day (B15), the day-of-job questions (B8), extra work found on site (B17),
 * a return visit (B18), and a handyman ill on the day with the job offered round again (B19, B16). The models are scripted, so this proves what the skill and the gate do with the
 * signed words, not what a live model writes.
 *
 * Intent: HAO-1113's booking piece: a signed journey for each thing the skill does with no person.
 */
import { describe, expect, it } from 'vitest';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { loadJourneys, playJourney } from '@handy-os/evals';
import { createV1Door } from './v1-door';

const { journeys } = loadJourneys();
const booking = [
  'booking-paid-without-date',
  'booking-day-of-job-questions',
  'booking-on-site-amendment',
  'booking-return-visit',
  'booking-handyman-ill',
].map((id) => journeys.find((journey) => journey.id === id)!);

describe('the booking skill’s signed journeys', () => {
  it('are in the catalogue and cite the rule they prove', () => {
    expect(booking.every(Boolean)).toBe(true);
    expect(booking.map((journey) => journey.rules)).toEqual([
      ['B15'],
      ['B8', 'B4'],
      ['B17', 'B4'],
      ['B18'],
      ['B19', 'B16'],
    ]);
  });

  it.each(booking.map((journey) => [journey.id, journey] as const))(
    'plays %s as signed',
    async (_id, journey) => {
      const isolated = await createTestDatabase();
      try {
        const seeded = (await seedTestBusinesses(isolated.db)).first;
        const report = await playJourney(
          createV1Door(isolated.db, seeded, isolated.admin, { quoteAsReply: true }),
          journey,
        );
        expect(report.failures).toEqual([]);
      } finally {
        await isolated.close();
      }
    },
    240_000,
  );
});
