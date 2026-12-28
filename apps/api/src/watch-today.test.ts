/**
 * Intent: HAO-1113's watch skill clears a held card once its job has ended, and the card leaves Ben's
 * Today queue and his 8am brief with it, while a card that asks a person something stays. Each card
 * is read where Ben reads it: the queue behind Today and the brief's list of what needs him.
 */
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseAddressMissing, raiseException } from '@handy-os/desk';
import { watchStuckWork } from '@handy-os/orchestration';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deskBrief } from './views/brief';
import { exceptionsQueue } from './views/desk';

/** Tuesday 6 October 2026, 08:30 in the UK. */
const NOW = new Date('2026-10-06T07:30:00Z');
const BY = systemActor('watch-today-test');

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 300_000);
afterAll(() => t?.close());

const reasonsOnToday = () =>
  withBusiness(t.db, business, async (scope) =>
    (await exceptionsQueue(scope, NOW)).items
      .filter((item) => item.job?.jobId === business.jobId)
      .map((item) => ('reason' in item ? item.reason : item.kind)),
  );
const idsInBrief = () =>
  withBusiness(t.db, business, async (scope) =>
    (await deskBrief(scope, NOW, business.parties.operator)).items.map((item) => item.id),
  );

describe('a held card whose job has ended', () => {
  it('leaves Today and the brief when the watch clears it, and a card that needs a person stays', async () => {
    await withBusiness(t.db, business, async (scope) => {
      await raiseAddressMissing(scope, { jobId: business.jobId, by: BY, at: NOW });
      await raiseException(scope, {
        jobId: business.jobId,
        kind: 'held',
        reason: 'late_no_day',
        context: {},
        key: 'held:late_no_day:watch-today',
        by: BY,
        at: NOW,
      });
    });
    expect((await reasonsOnToday()).sort()).toEqual(['address_missing', 'late_no_day']);
    const briefBefore = await idsInBrief();

    // A plain stage move, not Ben's cancel, which would clear placement cards by itself.
    await withBusiness(t.db, business, async (scope) => {
      const [job] = await scope.tx
        .select({ stage: schema.jobs.stage })
        .from(schema.jobs)
        .where(eq(schema.jobs.id, business.jobId));
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'cancelled' })
        .where(eq(schema.jobs.id, business.jobId));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: BY,
        subjectId: business.jobId,
        jobId: business.jobId,
        payload: { from: job!.stage as never, to: 'cancelled' },
        idempotencyKey: 'test:watch-today:cancelled',
        occurredAt: NOW,
      });
    });
    expect(await reasonsOnToday()).toContain('address_missing');
    expect(await watchStuckWork(t.db, business, { now: NOW })).toMatchObject({ cleared: 1, closed: 0 });

    expect(await reasonsOnToday()).toEqual(['late_no_day']);
    expect(await idsInBrief()).toHaveLength(briefBefore.length - 1);
  });
});
