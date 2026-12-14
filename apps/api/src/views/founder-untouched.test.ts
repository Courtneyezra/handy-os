/**
 * Intent: HAO-1117, "the founder's week leads with the share of paid jobs nobody touched". A job
 * paid for in the week counts as touched when a card was raised on it or a person took its thread,
 * and as untouched otherwise; the share and the jobs behind it come from those records.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseComplaint } from '@handy-os/desk';
import { seedFixtureHandyman, seedQuoteFixture } from '../quote-fixtures';
import { founderView } from './founder';
import { lastClosedWeek } from './london';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

describe('the founder’s share of paid jobs nobody touched', () => {
  it('counts a paid job touched by a card or a person’s taking its thread, and no other', async () => {
    const now = new Date();
    const week = lastClosedWeek(now);
    const inWeek = new Date(week.start.getTime() + 60 * 60_000);
    const sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', inWeek);
    const job = (title: string) => seedQuoteFixture(t.db, seeded.first, { handyman: sam, title });
    const paid = (jobId: string, at = inWeek) =>
      withBusiness(t.db, seeded.first, (scope) =>
        appendEvent(scope, {
          type: 'checkout.paid',
          actor: systemActor('test'),
          subjectId: randomUUID(),
          jobId,
          payload: { invoiceId: randomUUID(), paymentId: randomUUID() },
          idempotencyKey: `test:paid:${jobId}`,
          occurredAt: at,
        }),
      );

    const clean = await job('Hang a shelf');
    const carded = await job('Mend a fence');
    const taken = await job('Fix a tap');
    const earlier = await job('Seal a sill');
    const unpaid = await job('Paint a door');
    for (const quote of [clean, carded, taken]) await paid(quote.jobId);
    await paid(earlier.jobId, new Date(week.start.getTime() - 24 * 60 * 60_000));
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseComplaint(scope, {
        jobId: carded.jobId,
        subjectId: randomUUID(),
        by: systemActor('test'),
        at: inWeek,
      }),
    );
    await withBusiness(t.db, seeded.first, (scope) =>
      appendEvent(scope, {
        type: 'human.took_thread',
        actor: partyActor(seeded.first.parties.operator),
        subjectId: randomUUID(),
        jobId: taken.jobId,
        payload: {},
        idempotencyKey: `test:took:${taken.jobId}`,
        occurredAt: inWeek,
      }),
    );

    const { week: figures } = await withBusiness(t.db, seeded.first, (scope) => founderView(scope, now));
    const ours = new Set([clean, carded, taken, earlier, unpaid].map((quote) => quote.jobId));
    expect(figures.untouched.numerator).toBe(1);
    expect(figures.untouched.denominator).toBe(3);
    expect(figures.untouched.rate).toBeCloseTo(1 / 3);
    expect(figures.untouched.jobs.filter((row) => ours.has(row.jobId))).toEqual([
      { jobId: clean.jobId, title: 'Hang a shelf' },
    ]);
  });
});
