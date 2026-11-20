/** Ben's existing queue action can place or reoffer an accepted job held for review. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conversationOf } from '@handy-os/comms';
import { ExceptionsView, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions } from '@handy-os/desk';
import { createParty, loadPrincipal } from '@handy-os/identity';
import { respondToOffer, startOfferChain, reviewAcceptedAssignment } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import { reassignDeskException } from './actions/exceptions';
import { exceptionsQueue } from './views/desk';

let t: TestDatabase;
let seeded: SeededBusinesses;
const NOW = new Date('2026-10-06T09:00:00Z');
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());
async function waiting() {
  const business = seeded.first;
  const skill = `test_${randomUUID()}`;
  const first = await addTestHandyman(t.db, business, { skills: [skill], now: NOW });
  const next = await addTestHandyman(t.db, business, { skills: [skill], now: NOW });
  const customer = await withBusiness(t.db, business, (scope) =>
    createParty(scope, { displayName: 'Invented Customer', createdFrom: 'staff', by: systemActor('test') }),
  );
  const jobId = await addTestJob(t.db, business, {
    skills: [skill],
    customerPartyId: customer,
    priced: true,
  });
  const step = await withBusiness(t.db, business, (scope) =>
    startOfferChain(scope, { jobId, by: systemActor('test') }, NOW),
  );
  if (step.outcome !== 'offered') throw new Error('fixture needs an offer');
  const accepted = await withBusiness(t.db, business, async (scope) =>
    respondToOffer(
      scope,
      {
        offerId: step.offerId,
        response: 'accepted',
        by: (await loadPrincipal(scope, step.contractorPartyId))!,
      },
      NOW,
    ),
  );
  if (accepted.response !== 'accepted') throw new Error('fixture needs acceptance');
  // Two office hours after his nudge (the founder’s decision of 18 Nov 2026): the card is Ben's.
  const now = new Date('2026-10-06T13:00:00Z');
  await withBusiness(t.db, business, (scope) => reviewAcceptedAssignment(scope, accepted.assignmentId, now));
  const operator = (await withBusiness(t.db, business, (scope) =>
    loadPrincipal(scope, business.parties.operator),
  ))!;
  return {
    customer,
    jobId,
    next: step.contractorPartyId === first ? next : first,
    operator,
    now,
    key: `held:assignment_review:${accepted.assignmentId}`,
  };
}

describe('accepted-offer review in Ben’s queue', () => {
  it('places the held job with another handyman and closes the assistance card', async () => {
    const f = await waiting();
    const view = ExceptionsView.parse(
      await withBusiness(t.db, f.operator, (scope) => exceptionsQueue(scope, f.now)),
    );
    const card = view.items.find((item) => item.id === f.key);
    expect(card).toMatchObject({ kind: 'held', reason: 'accepted_offer_review' });
    if (card?.kind !== 'held') throw new Error('expected accepted-review card');
    const pick = card.handymen?.find((candidate) => candidate.partyId === f.next);
    expect(pick).toBeDefined();
    expect(
      await reassignDeskException(t.db, f.operator, f.key, { contractorPartyId: pick!.partyId }, f.now),
    ).toMatchObject({ outcome: 'assigned' });
    const leads = await t.admin<{ contractor_party_id: string; released_reason: string | null }>(
      'select contractor_party_id, released_reason from assignments where business_id = $1 and job_id = $2 order by assigned_at',
      [seeded.first.businessId, f.jobId],
    );
    expect(leads).toHaveLength(2);
    expect(leads[0]?.released_reason).toBe('reassigned');
    expect(leads[1]).toMatchObject({ contractor_party_id: f.next, released_reason: null });
    expect(
      (await withBusiness(t.db, seeded.first, (scope) => listOpenExceptions(scope))).some(
        (card) => card.key === f.key,
      ),
    ).toBe(false);
  });

  it('reoffers accepted work and returns contact to the desk while the next handyman decides', async () => {
    const f = await waiting();
    expect(await reassignDeskException(t.db, f.operator, f.key, { reoffer: true }, f.now)).toMatchObject({
      outcome: 'reoffered',
    });
    const [offer] = await t.admin<{ contractor_party_id: string }>(
      'select contractor_party_id from offers where business_id = $1 and job_id = $2 and response is null',
      [seeded.first.businessId, f.jobId],
    );
    expect(offer?.contractor_party_id).toBe(f.next);
    expect(
      await withBusiness(t.db, seeded.first, (scope) => conversationOf(scope, f.customer)),
    ).toMatchObject({ control: 'desk' });
  });
});
