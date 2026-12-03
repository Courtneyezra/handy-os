/**
 * Who hears of a paid job to claim (customer picks): every eligible handyman, closest first. Invented
 * handymen and jobs only.
 */
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { choosePicksAlerts, vetHandyman } from './picks';
import { addTestHandyman, addTestJob, milesNorth, TEST_CENTRE } from './testing';

const NOW = new Date('2026-11-23T10:00:00Z');
const BY = systemActor('picks-alerts-test');

let t: TestDatabase;
let business: SeededBusiness;
const near = { far: '', mid: '', close: '' };

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  const add = async (base: { latitude: number; longitude: number }) => {
    const partyId = await addTestHandyman(t.db, business, { skills: ['plumbing'], base, now: NOW });
    await withBusiness(t.db, business, (scope) =>
      vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
    );
    return partyId;
  };
  near.far = await add(milesNorth(6));
  near.mid = await add(milesNorth(3));
  near.close = await add(TEST_CENTRE);
}, 300_000);
afterAll(() => t?.close());

const openJob = () =>
  addTestJob(t.db, business, { customerPartyId: business.parties.customer, skills: ['plumbing'] });
/** A job with a paid day up to claim. */
async function paidJob(): Promise<{ jobId: string; claimId: string }> {
  const jobId = await openJob();
  const claimId = randomUUID();
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx.insert(schema.jobClaims).values({
      id: claimId,
      businessId: scope.businessId,
      jobId,
      status: 'open',
      day: '2026-11-27',
      slot: 'am',
      minutes: 90,
      openedAt: NOW,
    });
    await appendEvent(scope, {
      type: 'job_claim.opened',
      actor: BY,
      subjectId: claimId,
      payload: { jobId, urgent: false, status: 'open' },
      idempotencyKey: `picks-alerts-test:job_claim:${claimId}`,
    });
  });
  return { jobId, claimId };
}
const chooseClaimable = (job: { jobId: string; claimId: string }) =>
  withBusiness(t.db, business, (scope) =>
    choosePicksAlerts(scope, { jobId: job.jobId, kind: 'claimable', subjectId: job.claimId }, NOW),
  );
/** Who of this test's handymen was chosen, in order (the seeded business has a handyman of its own). */
const ours = (chosen: { contractorPartyId: string }[]) =>
  chosen.map((a) => a.contractorPartyId).filter((id) => Object.values(near).includes(id));

// Intent: a paid job to claim alerts every eligible handyman, and a retry alerts nobody twice.
describe('choosePicksAlerts for a paid job to claim', () => {
  it('alerts every eligible handyman, closest first', async () => {
    expect(ours(await chooseClaimable(await paidJob()))).toEqual([near.close, near.mid, near.far]);
  });

  it('chooses nobody new when run again, and answers the same alerts', async () => {
    const job = await paidJob();
    const first = await chooseClaimable(job);
    expect(first.length).toBeGreaterThan(0);
    expect(await chooseClaimable(job)).toEqual(first);
    const rows = await withBusiness(t.db, business, (scope) =>
      scope.tx
        .select({ id: schema.picksAlerts.id })
        .from(schema.picksAlerts)
        .where(
          and(
            eq(schema.picksAlerts.businessId, scope.businessId),
            eq(schema.picksAlerts.subjectId, job.claimId),
          ),
        ),
    );
    expect(rows).toHaveLength(first.length);
  });
});
