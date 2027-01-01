/** A variant's month on a database put back as it started, scored. */
import type { SeededBusiness, TestDatabase } from '@handy-os/db/testing';
import { createTestDatabase, seedTestBusinesses, snapshotTestDatabase } from '@handy-os/db/testing';
import { scenarioClock } from './clock';
import { playMonth } from './play';
import { benchDrives, withRoadTable, type TableWatch } from './road-table';
import { drawMonth, type Scenario } from './scenario';
import { score, type Outcome, type Scores } from './score';
import type { Variant } from './variants';

export interface Bench {
  /** `table` counts the requests the app sent a road table while the month played. */
  play(
    scenario: Scenario,
    seed: number,
    variant: Variant,
  ): Promise<{ outcome: Outcome; scores: Scores; table: TableWatch }>;
  close(): Promise<void>;
}

/** `roads` is our own road table's address (`--roads`): every month is then scored on its road times. */
export async function openBench(options: { roads?: string } = {}): Promise<Bench> {
  const t: TestDatabase = await createTestDatabase();
  const business: SeededBusiness = (await seedTestBusinesses(t.db)).first;
  const reset = await snapshotTestDatabase(t);
  return {
    async play(scenario, seed, variant) {
      if (variant.roads && !options.roads)
        throw new Error(`${variant.name} books with a road table: name one with --roads`);
      await reset();
      const month = drawMonth(scenario, seed);
      // Under as_built the app books with the estimate whatever table is named (packages/orchestration/src/travel.ts),
      // so only a road variant with a packer strategy believes the table; the asks counted below check it.
      const strategy = variant.settings['allocation.strategy'] ?? 'as_built';
      const drives = benchDrives(options.roads, variant.roads === true && strategy !== 'as_built');
      const clock = scenarioClock(new Date(`${scenario.start}T06:00:00Z`));
      let played: { result: Outcome; watch: TableWatch };
      try {
        played = await withRoadTable(variant.roads ? options.roads : undefined, (table) =>
          playMonth({ t, business, month, variant, clock, drives, table }),
        );
      } finally {
        clock.restore();
      }
      const outcome = played.result;
      const places = [...Object.values(outcome.homes), ...outcome.visits.map((visit) => visit.place)];
      const planned = await drives.planned(places);
      const real = await drives.real(places);
      return { outcome, scores: score(outcome, scenario, { planned, real }), table: played.watch };
    },
    close: () => t.close(),
  };
}
