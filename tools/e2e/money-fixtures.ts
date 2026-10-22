/**
 * Synthetic proof for the desk's money and compliance screens: a customer with only an enquiry (so
 * their erasure is not refused for work in hand), and one weekly run that pays the seeded handyman.
 * Invented people, an Ofcom drama number and the recorded bank; no network.
 */
import { randomUUID } from 'node:crypto';
import { systemActor, type EventPayload, type EventType, type NewEvent } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { assignRole } from '@handy-os/identity';
import {
  createRecordedBankProvider,
  runWeeklyPayouts,
  setMoneySetting,
  setPayoutRecipient,
} from '@handy-os/money';

const FIXTURE = systemActor('iphone-money-fixture');

/** A customer who asked about one job and nothing more: the one the erasure journey forgets. */
export async function seedErasableCustomer(db: Database, business: SeededBusiness) {
  return withBusiness(db, business, async (scope) => {
    const record = <T extends EventType>(
      type: T,
      subjectId: string,
      payload: EventPayload<T>,
      about: Pick<NewEvent, 'jobId' | 'partyId'>,
    ) =>
      appendEvent(scope, {
        type,
        actor: FIXTURE,
        subjectId,
        payload,
        idempotencyKey: `iphone-money:${type}:${subjectId}`,
        ...about,
      });
    const partyId = randomUUID();
    await scope.tx.insert(schema.parties).values({
      id: partyId,
      businessId: scope.businessId,
      kind: 'person',
      displayName: 'Robin Example',
      createdFrom: 'seed',
    });
    await record('party.created', partyId, { kind: 'person', createdFrom: 'seed' }, { partyId });
    await assignRole(scope, { partyId, role: 'customer', by: FIXTURE });
    const identifierId = randomUUID();
    await scope.tx.insert(schema.partyIdentifiers).values({
      id: identifierId,
      businessId: scope.businessId,
      partyId,
      kind: 'phone_e164',
      value: '+447700900488',
      source: 'seed',
      isPrimary: true,
    });
    await record('party.identifier_added', identifierId, { partyId, kind: 'phone_e164' }, { partyId });
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Bleed the radiators',
      requestedByPartyId: partyId,
    });
    await record('objective.created', objectiveId, {}, { partyId });
    const jobId = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      customerPartyId: partyId,
    });
    await record('job.created', jobId, { objectiveId, stage: 'enquiry' }, { jobId, partyId });
    return { partyId, jobId };
  });
}

/** The seeded handyman's approved payout, sent by one weekly run through the recorded bank. */
export async function seedWeeklyRun(db: Database, business: SeededBusiness) {
  await withBusiness(db, business, async (scope) => {
    await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', FIXTURE);
    await setPayoutRecipient(scope, {
      partyId: business.parties.contractor,
      provider: 'revolut',
      recipientReference: 'cp_test_handyman_0001',
      by: FIXTURE,
    });
  });
  const at = new Date('2026-10-09T07:00:00Z');
  return runWeeklyPayouts(
    db,
    business,
    { weekEndingOn: '2026-10-09', now: at, by: FIXTURE },
    {
      provider: createRecordedBankProvider(
        { provider: 'revolut', transfers: [{ reference: 'rb_iphone_weekly', status: 'succeeded' }] },
        { now: () => at },
      ),
    },
  );
}
