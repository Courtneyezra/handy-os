/**
 * A notice the booking skill owed a customer that never went reaches Ben as an unsent-message card,
 * never silently: the job that carried it ran out of tries, once per notice.
 *
 * Intent: a lost message is a protected area (the review of HAO-1120); the paid-day ask, the ill
 * handyman's notice and the return visit's offer each leave a card when their job is given up on.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor, type QueueJobType } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createParty } from '@handy-os/identity';
import { addTestJob } from '@handy-os/orchestration/testing';
import { and, eq } from 'drizzle-orm';
import { deadQueueHandlers } from './handlers';
import type { QueueWork } from './queue';

const TEST = systemActor('booking-notice-lost-test');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

const inside = <R>(fn: (scope: BusinessScope) => Promise<R>) => withBusiness(t.db, business, fn);

const cards = (jobId: string) =>
  inside((scope) =>
    scope.tx
      .select({
        kind: schema.exceptions.kind,
        context: schema.exceptions.context,
        resolvedAt: schema.exceptions.resolvedAt,
      })
      .from(schema.exceptions)
      .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.jobId, jobId))),
  );

describe('a booking notice whose job ran out of tries', () => {
  it.each(['booking.paid_day_ask', 'booking.ill_run', 'booking.return_visit_run'] as const)(
    'leaves Ben one unsent-message card for %s, however often it is given up on',
    async (
      type: Extract<QueueJobType, 'booking.paid_day_ask' | 'booking.ill_run' | 'booking.return_visit_run'>,
    ) => {
      const customer = await inside((scope) =>
        createParty(scope, { displayName: 'Priya Example', createdFrom: 'staff', by: TEST }),
      );
      const jobId = await addTestJob(t.db, business, {
        customerPartyId: customer,
        skills: ['x'],
        priced: true,
      });
      const dead = deadQueueHandlers({ db: t.db })[type]!;
      const work = { type, payload: { jobId }, attempt: 5 } as unknown as QueueWork<typeof type>;
      const at = new Date('2026-12-01T10:00:00Z');
      await inside((scope) => dead(work, scope, at));
      await inside((scope) => dead(work, scope, at));
      expect(await cards(jobId)).toEqual([
        { kind: 'message_unsent', context: { refusal: 'booking_notice_unsent' }, resolvedAt: null },
      ]);
    },
  );
});
