/**
 * A repair a landlord asks for at their home, opened as an objective and a job in the enquiry stage:
 * from a finding on a home visit, or from a request on the home's list. Pricing it is the worker's.
 */
import { randomUUID } from 'node:crypto';
import type { Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { recordRepairAtIntake } from '@handy-os/desk';

export async function openLandlordRepair(
  scope: BusinessScope,
  input: { landlordPartyId: string; propertyId: string; title: string; summary: string; by: Actor },
): Promise<string> {
  const objectiveId = randomUUID();
  await scope.tx.insert(schema.objectives).values({
    id: objectiveId,
    businessId: scope.businessId,
    title: input.title,
    propertyId: input.propertyId,
    requestedByPartyId: input.landlordPartyId,
  });
  await appendEvent(scope, {
    type: 'objective.created',
    actor: input.by,
    subjectId: objectiveId,
    payload: {},
    idempotencyKey: `objective.created:${objectiveId}`,
    partyId: input.landlordPartyId,
  });
  const jobId = randomUUID();
  await scope.tx.insert(schema.jobs).values({
    id: jobId,
    businessId: scope.businessId,
    objectiveId,
    customerPartyId: input.landlordPartyId,
    propertyId: input.propertyId,
    scope: { summary: input.summary },
  });
  await appendEvent(scope, {
    type: 'job.created',
    actor: input.by,
    subjectId: jobId,
    payload: { objectiveId, stage: 'enquiry' },
    idempotencyKey: `job.created:${jobId}`,
    jobId,
    partyId: input.landlordPartyId,
  });
  await recordRepairAtIntake(scope, jobId, input.by);
  return jobId;
}
