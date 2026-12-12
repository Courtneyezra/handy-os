/**
 * The fifteen desk-chat journeys, played from the signed files under packages/evals/journeys as
 * written, with the quote sent as the desk's own reply (`quoteAsReply`, as production runs it).
 * The models are scripted, so this proves what the desk and its gates do with the signed words, not
 * what a live model writes.
 *
 * Intent: HAO-967's approved plan, step 4: the tests play the signed files, not a partial copy.
 */
import { describe, expect, it } from 'vitest';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { DESK_JOURNEY_IDS, loadJourneys, playJourney } from '@handy-os/evals';
import { createV1Door } from './v1-door';

/** Journeys the signed catalogue marks pending, with the reason it gives. A journey leaves this list when it plays. */
const { journeys } = loadJourneys();
const desk = DESK_JOURNEY_IDS.map((id) => journeys.find((journey) => journey.id === id)!);

describe('the signed desk journeys', () => {
  it('are the fifteen the catalogue holds', () => {
    expect(desk).toHaveLength(15);
    expect(desk.every(Boolean)).toBe(true);
  });

  it('have no scripted customer beat without words', () => {
    const wordless = desk
      .filter((journey) => !journey.pending)
      .flatMap((journey) =>
        journey.stages.flatMap((stage) =>
          stage.beats
            .filter((beat) => beat.do === 'customer' && !beat.text && !beat.media)
            .map(() => `${journey.id} ${stage.id}`),
        ),
      );
    expect(wordless).toEqual([]);
  });

  it.each(desk.filter((journey) => !journey.pending).map((journey) => [journey.id, journey] as const))(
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
