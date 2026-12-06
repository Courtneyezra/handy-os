/**
 * The worker starts only on the schema its build was made for. The source is the production error
 * sweep: on the release that added home visit pay, the worker's stall watch, waiting notices and
 * call cards each failed once with "column does not exist" on `exceptions.home_visit_id`, because
 * the worker started them before the API's pre-deploy command had run that release's migration.
 */
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { closeCallCards, scheduleWaitingNotices } from '@handy-os/comms';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  migrationsBefore,
  MIGRATIONS_FOLDER,
  type TestDatabase,
} from '@handy-os/db/testing';
import { watchCustomerWaiting } from './customer-waiting';
import { untilMigrated } from './migrated';

const RELEASE_MIGRATION = '0136_home_visit_pay';

const context = { businessId: randomUUID() };
/** A worker that has every migration it needs must not wait at all. */
const neverWait = () => Promise.reject(new Error('the worker waited for a migration it already has'));

let previous: TestDatabase;
let current: TestDatabase;
let olderBuild: string;

beforeAll(async () => {
  previous = await createTestDatabase({ before: RELEASE_MIGRATION });
  current = await createTestDatabase();
  olderBuild = await migrationsBefore(RELEASE_MIGRATION);
});
afterAll(async () => {
  await previous.close();
  await current.close();
  await rm(olderBuild, { recursive: true, force: true });
});

it("holds the stall watch, waiting notices and call cards until the release's migration is in", async () => {
  let waits = 0;
  const clocks = untilMigrated(previous.db, MIGRATIONS_FOLDER, async () => {
    waits += 1;
    // The API's pre-deploy command runs while the new worker waits.
    await previous.migrate();
  }).then(() =>
    Promise.all([
      watchCustomerWaiting(previous.db, context),
      withBusiness(previous.db, context, (scope) => scheduleWaitingNotices(scope, new Date())),
      closeCallCards(previous.db, context),
    ]),
  );
  await expect(clocks).resolves.toEqual([{ raised: [], cleared: [] }, 0, 0]);
  expect(waits).toBe(1);
});

it('starts at once on a database that has every migration', async () => {
  await expect(untilMigrated(current.db, MIGRATIONS_FOLDER, neverWait)).resolves.toBeUndefined();
});

it('starts at once on a database a newer release has migrated, as after a rollback', async () => {
  await expect(untilMigrated(current.db, olderBuild, neverWait)).resolves.toBeUndefined();
});
