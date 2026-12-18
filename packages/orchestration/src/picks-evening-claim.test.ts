/**
 * A paid evening job on the Feed (HAO-454 plan: a Feed claim is open only to handymen with that evening
 * free). Invented handymen and jobs only.
 */
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { setStandingDay } from '@handy-os/scheduling';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claimJob, PicksRefusal, vetHandyman } from './picks';
import { addTestHandyman, addTestJob } from './testing';

const NOW = new Date('2026-11-23T10:00:00Z');
const BY = systemActor('picks-evening-claim-test');
// 2026-11-27 is a Friday, weekday 5.
const FRIDAY = '2026-11-27';

let t: TestDatabase;
let business: SeededBusiness;
const handymen = { evening: '', daytimeOnly: '' };

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  for (const [key, evening] of [
    ['evening', true],
    ['daytimeOnly', false],
  ] as const) {
    const partyId = await addTestHandyman(t.db, business, { skills: ['plumbing'], now: NOW });
    await withBusiness(t.db, business, async (scope) => {
      await vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW);
      await setStandingDay(
        scope,
        { partyId, dayOfWeek: 5, startTime: '09:00', endTime: '18:00', isActive: true, evening, by: BY },
        new Date(NOW.getTime() - 1),
      );
    });
    handymen[key] = partyId;
  }
}, 300_000);
afterAll(() => t?.close());

async function eveningJob(): Promise<string> {
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: ['plumbing'],
  });
  const claimId = randomUUID();
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx.insert(schema.jobClaims).values({
      id: claimId,
      businessId: scope.businessId,
      jobId,
      status: 'open',
      day: FRIDAY,
      slot: 'evening',
      minutes: 90,
      openedAt: NOW,
    });
    await appendEvent(scope, {
      type: 'job_claim.opened',
      actor: BY,
      subjectId: claimId,
      payload: { jobId, urgent: false, status: 'open' },
      idempotencyKey: `picks-evening-claim-test:job_claim:${claimId}`,
    });
  });
  return jobId;
}
const claim = (jobId: string, contractorPartyId: string) =>
  withBusiness(t.db, business, (scope) => claimJob(scope, { jobId, contractorPartyId }, NOW));

describe('claiming an evening job from the Feed', () => {
  it('refuses a handyman whose evening is not open, and books it to one whose is', async () => {
    const jobId = await eveningJob();
    await expect(claim(jobId, handymen.daytimeOnly)).rejects.toMatchObject({
      refusal: 'day_unavailable',
    });
    await expect(claim(jobId, handymen.daytimeOnly)).rejects.toBeInstanceOf(PicksRefusal);

    await claim(jobId, handymen.evening);
    const bookings = await withBusiness(t.db, business, (scope) =>
      scope.tx
        .select({ slot: schema.bookings.slot, party: schema.bookings.contractorPartyId })
        .from(schema.bookings)
        .where(eq(schema.bookings.jobId, jobId)),
    );
    expect(bookings).toEqual([{ slot: 'evening', party: handymen.evening }]);
  });
});
