/**
 * Ben's placing of a tree job (HAO-1716, plan answer "subcontracted qualified tree surgeon"): it skips
 * the matcher, so the qualification has to be checked where he places the job.
 */
import { TREE_WORK_ACCREDITATION, TREE_WORK_SCOPE_KEY } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadPrincipal } from '@handy-os/identity';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { assignByOperator } from './assignments';
import { addTestHandyman, addTestJob } from './testing';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const NOW = new Date('2026-10-06T09:00:00Z');

const place = (jobId: string, contractorPartyId: string) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    const by = (await loadPrincipal(scope, seeded.first.parties.operator))!;
    return assignByOperator(scope, { jobId, contractorPartyId, by }, NOW);
  });

it('places a tree job only with a handyman holding the tree surgery accreditation', async () => {
  const plain = await addTestHandyman(t.db, seeded.first, { skills: ['tree'], now: NOW });
  const tree = await addTestHandyman(t.db, seeded.first, {
    skills: ['tree'],
    accreditations: [TREE_WORK_ACCREDITATION],
    now: NOW,
  });
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: ['tree'],
    scope: { [TREE_WORK_SCOPE_KEY]: true },
  });

  await expect(place(jobId, plain)).rejects.toThrow(/tree surgery/);
  await expect(place(jobId, tree)).resolves.toHaveProperty('assignmentId');
});

it('places an ordinary job with any handyman, as before', async () => {
  const plain = await addTestHandyman(t.db, seeded.first, { skills: ['tiling'], now: NOW });
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: ['tiling'],
  });
  await expect(place(jobId, plain)).resolves.toHaveProperty('assignmentId');
});
