/**
 * The desk's vitals (the desk hub plan): the last closed week against the week before, counted as the
 * founder's week counts it, with what customers paid in summed from the ledger.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { credit, debit, postEntry } from '@handy-os/money';
import { founderView } from './founder';
import { deskVitals } from './vitals';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

const WEEK = 7 * 24 * 60 * 60_000;

const paid = (occurredAt: Date, pence: number) =>
  withBusiness(t.db, seeded.first, (scope) =>
    postEntry(scope, {
      kind: 'customer_payment',
      occurredAt,
      postings: [debit('provider_clearing', pence), credit('sales', pence)],
      by: systemActor('test'),
      idempotencyKey: randomUUID(),
    }),
  );

describe('the desk’s vitals', () => {
  it('reads the last closed week and the week before it, each with what was paid in', async () => {
    await paid(new Date('2031-03-04T10:00:00Z'), 28400);
    await paid(new Date('2031-02-25T10:00:00Z'), 9900);
    // Wednesday 12 March 2031: the closed week is Monday 3 to Sunday 9 March.
    const view = await withBusiness(t.db, seeded.first, (scope) =>
      deskVitals(scope, new Date('2031-03-12T12:00:00Z')),
    );
    expect(view.week).toMatchObject({ from: '2031-03-03', to: '2031-03-09', paidInPence: 28400 });
    expect(view.previousWeek).toMatchObject({ from: '2031-02-24', to: '2031-03-02', paidInPence: 9900 });
  });

  it('counts enquiries and quotes booked as the founder’s week does', async () => {
    // The seeded jobs are made now, so they fall in the week that has closed a week from now.
    const later = new Date(Date.now() + WEEK);
    const { vitals, founder } = await withBusiness(t.db, seeded.first, async (scope) => ({
      vitals: await deskVitals(scope, later),
      founder: await founderView(scope, later),
    }));
    expect(vitals.week.enquiries).toBeGreaterThan(0);
    expect(vitals.week.enquiries).toBe(founder.week.enquiries.count);
    expect(vitals.week.quotesSent).toBe(founder.week.quoteToBooking.denominator);
    expect(vitals.week.quotesBooked).toBe(founder.week.quoteToBooking.numerator);
    expect(vitals.previousWeek.enquiries).toBe(founder.previousWeek.enquiries.count);
  });
});
