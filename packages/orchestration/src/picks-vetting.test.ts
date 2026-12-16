/**
 * Who can take work. Whoever would promise a customer a handyman asks this first, and a job with
 * nobody eligible goes to Ben (the fix asked for on 30 Nov 2026). Invented handymen only.
 */
import { systemActor, type JobCategory } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { revokeRole } from '@handy-os/identity';
import { eligibleForJob, vettedHandymen } from '@handy-os/scheduling';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assignLead } from './assignments';
import { nobodyEligible, vetHandyman } from './picks';
import { addTestHandyman, addTestJob, milesNorth, type TestJob } from './testing';

/** 00:30 on 16 June in the UK, still the 15th in UTC. */
const NOW = new Date('2026-06-15T23:30:00Z');
const APPROVED = new Date('2026-06-01T09:00:00Z');
const BY = systemActor('vetting-test');

let t: TestDatabase;
let business: SeededBusiness;
let lastDay = '';

async function handyman(
  displayName: string,
  vetting: { approved: boolean; insuredUntil: string | null },
  skills: readonly string[] = ['plumbing'],
): Promise<string> {
  const partyId = await addTestHandyman(t.db, business, { skills, now: APPROVED, displayName });
  await withBusiness(t.db, business, (scope) =>
    vetHandyman(scope, { partyId, ...vetting, by: BY }, APPROVED),
  );
  return partyId;
}

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  // The seed's own handyman is vetted; he is stood down so only this file's cast is.
  await withBusiness(t.db, business, (scope) =>
    vetHandyman(
      scope,
      { partyId: business.parties.contractor, approved: false, insuredUntil: null, by: BY },
      APPROVED,
    ),
  );
  lastDay = await handyman('Last Day', { approved: true, insuredUntil: '2026-06-16' });
  await handyman('Ran Out', { approved: true, insuredUntil: '2026-06-15' });
  await handyman('No Date', { approved: true, insuredUntil: null });
  await handyman('Not Approved', { approved: false, insuredUntil: '2027-06-01' });
  const stopped = await handyman('Work Stopped', { approved: true, insuredUntil: '2027-06-01' });
  await withBusiness(t.db, business, (scope) =>
    revokeRole(scope, { partyId: stopped, role: 'contractor', by: BY }),
  );
}, 300_000);
afterAll(() => t?.close());

describe('vettedHandymen', () => {
  it('lists only those approved, insured to the UK day and still working with the business', async () => {
    const vetted = await withBusiness(t.db, business, (scope) => vettedHandymen(scope, NOW));
    expect(vetted.map((h) => [h.name, h.insuredUntil])).toEqual([['Last Day', '2026-06-16']]);
  });
});

describe('nobodyEligible', () => {
  const job = (skills: readonly string[]) =>
    addTestJob(t.db, business, { customerPartyId: business.parties.customer, skills });
  const nobody = (jobId: string) =>
    withBusiness(t.db, business, (scope) => nobodyEligible(scope, jobId, NOW));

  it('is so for an open job whose trade no vetted handyman has, and not for one he has', async () => {
    expect(await nobody(await job(['tiling']))).toBe(true);
    expect(await nobody(await job(['plumbing']))).toBe(false);
  });

  it('is not said of a job a handyman already holds', async () => {
    const held = await job(['tiling']);
    await withBusiness(t.db, business, (scope) =>
      assignLead(scope, { jobId: held, contractorPartyId: lastDay, by: BY }, NOW),
    );
    expect(await nobody(held)).toBe(false);
  });
});

describe('eligibleForJob', () => {
  const eligible = async (job: Omit<TestJob, 'customerPartyId'>) => {
    const jobId = await addTestJob(t.db, business, { customerPartyId: business.parties.customer, ...job });
    const names = await withBusiness(t.db, business, (scope) => eligibleForJob(scope, jobId, NOW));
    return names.map((h) => [h.name, h.miles]);
  };

  it('keeps a vetted handyman whose trade the job is, inside his radius', async () => {
    expect(await eligible({ skills: ['Plumbing'], location: milesNorth(4) })).toEqual([
      ['Last Day', expect.closeTo(4, 1)],
    ]);
  });

  it('drops him for a trade he does not do', async () => {
    expect(await eligible({ skills: ['plumbing', 'tiling'] })).toEqual([]);
  });

  it('drops him for an accreditation he does not hold', async () => {
    expect(await eligible({ skills: ['plumbing'], accreditations: ['gas_safe'] })).toEqual([]);
  });

  it('drops him for a job outside his radius', async () => {
    expect(await eligible({ skills: ['plumbing'], location: milesNorth(15) })).toEqual([]);
  });

  it('keeps him, at no distance, for a job whose address is not placed yet', async () => {
    expect(await eligible({ skills: ['plumbing'], location: null })).toEqual([['Last Day', null]]);
  });

  it('offers a quoted job in a trade added later to a handyman holding the old Other tick, as to one who ticked it', async () => {
    await handyman('Old Other', { approved: true, insuredUntil: '2026-06-16' }, ['other']);
    await handyman('Ticked Windows', { approved: true, insuredUntil: '2026-06-16' }, ['windows']);
    const names = async (priced: JobCategory, skills: string[] = []) =>
      ((await eligible({ skills, priced, location: null })) as [string, null][]).map(([name]) => name).sort();
    expect(await names('windows')).toEqual(['Old Other', 'Ticked Windows']);
    // The old tick covers only the added trades, never an older one.
    expect(await names('plumbing_minor')).toEqual(['Last Day']);
    // A trade a task names is held only by its own tick.
    expect(await names('windows', ['windows'])).toEqual(['Ticked Windows']);
  });
});
