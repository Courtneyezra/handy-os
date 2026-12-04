/** An invented customer with one job still to be quoted, for Ben to quote by hand on the desk. */
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { seedFixtureCustomer } from '@handy-os/api/testing';
import { addIdentifier } from '@handy-os/identity';
import { addTestJob } from '@handy-os/orchestration/testing';

export async function seedDeskQuoteJob(db: Database, business: SeededBusiness) {
  const customerPartyId = await seedFixtureCustomer(db, business, 'Quinn Example');
  await withBusiness(db, business, (scope) =>
    addIdentifier(scope, {
      partyId: customerPartyId,
      address: { kind: 'phone_e164', value: '+447700900177' },
      source: 'seed',
      by: systemActor('fixtures'),
    }),
  );
  const jobId = await addTestJob(db, business, { customerPartyId, skills: ['general'], postcode: 'NG1 1AA' });
  return { jobId };
}
