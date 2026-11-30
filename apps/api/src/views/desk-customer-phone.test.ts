/**
 * The customer's own number on the desk's job list and job sheet, once their data has been erased.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { eraseParty } from '@handy-os/compliance';
import { seedCustomerHistory } from '@handy-os/compliance/testing';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadPrincipal } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { deskJobs } from './desk';
import { jobSheet } from './sheet';

const NOW = new Date('2026-10-10T10:00:00Z');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 180_000);
afterAll(() => t.close());

// Intent (the ask for the desk's call-back number): an erased number is never shown.
it('shows the desk a customer’s number, and nothing in its place once it is erased', async () => {
  const files = memoryObjectStore({ durability: 'stored' });
  const history = await seedCustomerHistory(t.db, business.businessId, {
    name: 'Marlow Fenwick',
    phone: '+447700900910',
    email: 'marlow.fenwick@example.invalid',
    street: '20 Imaginary Lane',
    postcode: 'DE72 3ZZ',
    at: new Date('2026-10-01T09:00:00Z'),
    files,
  });
  const read = () =>
    withBusiness(t.db, business, async (scope) => {
      const operator = (await loadPrincipal(scope, business.parties.operator))!;
      const card = (await deskJobs(scope, operator)).jobs.find((job) => job.jobId === history.jobId);
      const sheet = await jobSheet(scope, operator, history.jobId, NOW);
      return { card, visit: sheet?.visit };
    });

  const before = await read();
  expect(before.card?.customerPhone).toBe('+447700900910');
  expect(before.visit?.customerPhone).toBe('+447700900910');

  const outcome = await eraseParty(
    t.db,
    business,
    { partyId: history.partyId, by: systemActor('test'), verifiedBy: 'same_number', now: NOW },
    { files },
  );
  expect(outcome.outcome).toBe('erased');

  // The finished job stays on the desk; its customer's number does not.
  const after = await read();
  expect(after.card).toMatchObject({ customerPartyId: history.partyId });
  expect(after.card).not.toHaveProperty('customerPhone');
  expect(after.visit).toBeTruthy();
  expect(after.visit).not.toHaveProperty('customerPhone');
});
