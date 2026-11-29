import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { deskJobs, exceptionsQueue } from './desk';

it('counts active work only while retaining finished jobs in the desk list', async () => {
  const t = await createTestDatabase();
  try {
    const { first } = await seedTestBusinesses(t.db);
    const id = randomUUID();
    await withBusiness(t.db, first, async (scope) => {
      const [job] = await scope.tx.select().from(schema.jobs).where(eq(schema.jobs.id, first.jobId));
      await scope.tx
        .insert(schema.jobs)
        .values({ ...job!, id, businessId: first.businessId, stage: 'scheduled' });
      await appendEvent(scope, {
        type: 'job.created',
        actor: systemActor('test'),
        subjectId: id,
        payload: { objectiveId: job!.objectiveId, stage: 'scheduled' },
        idempotencyKey: `test:job:${id}`,
      });
    });
    const queue = () => withBusiness(t.db, first, (scope) => exceptionsQueue(scope, new Date()));
    const active = (await queue()).runningFine;
    if (active === undefined) throw new Error('Expected the active work count to be present');
    expect(active).toBeGreaterThan(0);
    let previous: 'scheduled' | 'done' = 'scheduled';
    for (const stage of ['done', 'closed'] as const) {
      await withBusiness(t.db, first, async (scope) => {
        await scope.tx
          .update(schema.jobs)
          .set({ stage })
          .where(and(eq(schema.jobs.businessId, first.businessId), eq(schema.jobs.id, id)));
        await appendEvent(scope, {
          type: 'job.stage_changed',
          actor: systemActor('test'),
          subjectId: id,
          payload: { from: previous, to: stage },
          idempotencyKey: `test:stage:${id}:${stage}`,
        });
      });
      expect((await queue()).runningFine).toBe(active - 1);
      const listed = await withBusiness(t.db, first, (scope) =>
        deskJobs(scope, {
          businessId: first.businessId,
          partyId: first.parties.operator,
          roles: ['operator'],
        }),
      );
      expect(listed.jobs.some((job) => job.jobId === id)).toBe(true);
      previous = 'done';
    }
  } finally {
    await t.close();
  }
});
