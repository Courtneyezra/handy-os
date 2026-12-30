/**
 * The aftercare skill's seven signed journeys, played from the files under packages/evals/journeys as
 * written: the check a day after a job (rule B10), the review ask and a referral (B11), and a complaint
 * chased with the handyman and then handed to the seat or stopped by his answer (B12), and a guarantee
 * request asked once before it is handed on (B14). The models are scripted, so this proves
 * what the skill and the desk's gates do with the signed words, not what a live model writes.
 *
 * Intent: HAO-1113's aftercare piece: a signed journey for each thing the skill does with no person.
 */
import { describe, expect, it } from 'vitest';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { loadJourneys, playJourney } from '@handy-os/evals';
import { createV1Door } from './v1-door';

const { journeys } = loadJourneys();
const aftercare = [
  'aftercare-happy-check',
  'aftercare-review-and-referral',
  'aftercare-complaint-chased',
  'aftercare-failed-completion',
  'aftercare-guarantee-claim',
  'aftercare-complaint-answered',
  'aftercare-claim-clarified',
].map((id) => journeys.find((journey) => journey.id === id)!);

describe('the aftercare skill’s signed journeys', () => {
  it('are in the catalogue and cite the rule they prove', () => {
    expect(aftercare.every(Boolean)).toBe(true);
    expect(aftercare.map((journey) => journey.rules)).toEqual([
      ['B10'],
      ['B10', 'B11'],
      ['B12', 'H2'],
      ['B13'],
      ['B14', 'H2'],
      ['B12', 'H2'],
      ['B14', 'H2'],
    ]);
  });

  it.each(aftercare.map((journey) => [journey.id, journey] as const))(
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
    180_000,
  );
});
