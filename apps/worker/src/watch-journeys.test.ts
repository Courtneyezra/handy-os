/**
 * The watch skill's two signed journeys, played from the files under packages/evals/journeys as
 * written: rule A11 (a quoted conversation nobody takes up closes after 30 days) and the held card the
 * watch clears once its work is over. The models are scripted, so this proves what the watch and the
 * desk's gates do with the signed words, not what a live model writes.
 *
 * Intent: HAO-1113's watch skill piece: a signed journey for each card kind the skill owns (`held`) and
 * for rule A11, each showing the work resolved with no person.
 */
import { describe, expect, it } from 'vitest';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { loadJourneys, playJourney } from '@handy-os/evals';
import { createV1Door } from './v1-door';

const { journeys } = loadJourneys();
const watch = ['quoted-chat-closes-after-30-days', 'watch-clears-a-held-card'].map((id) =>
  journeys.find((journey) => journey.id === id)!,
);

describe('the watch skill’s signed journeys', () => {
  it('are in the catalogue and cite rule A11', () => {
    expect(watch.every(Boolean)).toBe(true);
    for (const journey of watch) expect(journey.rules).toContain('A11');
  });

  it.each(watch.map((journey) => [journey.id, journey] as const))(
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
