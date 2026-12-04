/**
 * An invented customer with one job still to be quoted, for Ben to quote by hand on the desk, and a
 * vetted handyman for it: with none the sent quote waits on his queue. The skill is its own, so no
 * other journey's job reaches this handyman.
 */
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { seedFixtureCustomer } from '@handy-os/api/testing';
import { addIdentifier } from '@handy-os/identity';
import { vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';

const SKILL = 'desk-quote';

export async function seedDeskQuoteJob(db: Database, business: SeededBusiness, now: Date) {
  const handyman = await addTestHandyman(db, business, { skills: [SKILL], displayName: 'Dana Example', now });
  await withBusiness(db, business, (scope) =>
    vetHandyman(
      scope,
      { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: systemActor('fixtures') },
      now,
    ),
  );
  const customerPartyId = await seedFixtureCustomer(db, business, 'Quinn Example');
  await withBusiness(db, business, (scope) =>
    addIdentifier(scope, {
      partyId: customerPartyId,
      address: { kind: 'phone_e164', value: '+447700900177' },
      source: 'seed',
      by: systemActor('fixtures'),
    }),
  );
  const jobId = await addTestJob(db, business, { customerPartyId, skills: [SKILL], postcode: 'NG1 1AA' });
  return { jobId };
}
