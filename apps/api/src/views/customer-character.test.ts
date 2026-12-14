/**
 * Intent: HAO-1101's approved plan: Ben's customer card shows one tool character, picked by the first
 * rule that fits from the customer's picture and the desk's reading of their writing, with a level for jobs paid.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createCaseFile, recordWritingStyle } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { deskCustomer } from './customer';

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 180_000);
afterAll(() => t.close());

const view = () =>
  withBusiness(t.db, business, (scope) => deskCustomer(scope, business.parties.customer, new Date()));

it('shows the Paintbrush, at Booked once for the seeded customer’s one paid job, when the desk has read nothing about them', async () => {
  const got = (await view())!.character!;
  expect([got.character, got.level, got.jobsPaid]).toEqual(['paintbrush', 'booked_once', 1]);
  expect(got.line.length).toBeGreaterThan(0);
});

it('shows the Screwdriver once the desk has read their writing as casual', async () => {
  const { file } = openConversation(
    { personId: business.parties.customer, text: 'hiya can u sort my tap x' },
    { newId: () => randomUUID() },
  );
  recordWritingStyle(file, { style: 'casual', turnId: file.turns[0]!.id });
  await withBusiness(t.db, business, (scope) =>
    createCaseFile(scope, {
      file,
      conversationId: business.conversationId,
      partyId: business.parties.customer,
      jobId: null,
      by: systemActor('test'),
    }),
  );
  const got = (await view())!.character!;
  expect(got.character).toBe('screwdriver');
  expect(got.because).toBe('Writes casually and briefly.');
});
