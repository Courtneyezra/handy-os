/** A variant's month on a database put back as it started, scored. */
import type { SeededBusiness, TestDatabase } from '@handy-os/db/testing';
import { createTestDatabase, seedTestBusinesses, snapshotTestDatabase } from '@handy-os/db/testing';
import { scenarioClock } from './clock';
import { benchDrive, playMonth } from './play';
import { withRoadTable } from './road-table';
import { drawMonth, type Scenario } from './scenario';
import { score, type Outcome, type Scores } from './score';
import type { Variant } from './variants';

export interface Bench {
  play(scenario: Scenario, seed: number, variant: Variant): Promise<{ outcome: Outcome; scores: Scores }>;
  close(): Promise<void>;
}

export async function openBench(): Promise<Bench> {
  const t: TestDatabase = await createTestDatabase();
  const business: SeededBusiness = (await seedTestBusinesses(t.db)).first;
  const reset = await snapshotTestDatabase(t);
  return {
    async play(scenario, seed, variant) {
      await reset();
      const month = drawMonth(scenario, seed);
      const clock = scenarioClock(new Date(`${scenario.start}T06:00:00Z`));
      let outcome: Outcome;
      try {
        outcome = await withRoadTable(variant.roads, () => playMonth({ t, business, month, variant, clock }));
      } finally {
        clock.restore();
      }
      const drive = await benchDrive([
        ...Object.values(outcome.homes),
        ...outcome.visits.map((visit) => visit.place),
      ]);
      return { outcome, scores: score(outcome, scenario, drive) };
    },
    close: () => t.close(),
  };
}
