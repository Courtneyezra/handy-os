/**
 * The seeded handyman's record as the team skill's tests and signed journeys set it up: his open
 * WhatsApp window, the day his insurance ends, jobs he completed with the customer's sign-off, and
 * complaints passed to him. `now` is the test's clock, read each time so a journey can move it.
 */
import { randomUUID } from 'node:crypto';
import { receiveMessage } from '@handy-os/comms';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import type { SeededBusiness, TestDatabase } from '@handy-os/db/testing';
import { eq } from 'drizzle-orm';

const BY = systemActor('test');
const DAY = 24 * 60 * 60_000;

export function teamFixtures(t: TestDatabase, business: SeededBusiness, now: () => Date) {
  const daysFromNow = (n: number) => new Date(now().getTime() + n * DAY);

  /** The handyman writes to the business on WhatsApp: his 24-hour window opens at `at`. */
  async function handymanWrites(at: Date = now()) {
    await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${business.contractorPhone}`,
        to: `whatsapp:${business.businessPhone}`,
        body: 'Morning',
        profileName: null,
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now: () => at },
    );
  }

  /** The seeded handyman's insurance now ends on this UK day. */
  const insuredUntil = (endsOn: string) =>
    withBusiness(t.db, business, async (scope) => {
      await scope.tx
        .update(schema.contractorProfiles)
        .set({ insuredUntil: endsOn })
        .where(eq(schema.contractorProfiles.id, business.contractorProfileId));
      await appendEvent(scope, {
        type: 'contractor.profile_set',
        actor: BY,
        subjectId: business.contractorProfileId,
        payload: { partyId: business.parties.contractor },
        partyId: business.parties.contractor,
        idempotencyKey: `test:team:insured:${endsOn}`,
        occurredAt: now(),
      });
    });

  /** A job the handyman completed, with the customer's own sign-off (or none), `daysAgo` before now. */
  async function completed(
    daysAgo: number,
    sign: { verdict: 'happy' | 'not_happy'; byCustomer: boolean },
    validation: 'passed' | 'failed' = 'passed',
  ) {
    const at = daysFromNow(-daysAgo);
    const jobId = randomUUID();
    const completionId = randomUUID();
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx.insert(schema.jobs).values({
        id: jobId,
        businessId: scope.businessId,
        objectiveId: business.objectiveId,
        customerPartyId: business.parties.customer,
        propertyId: business.propertyId,
        stage: 'done',
        firstTouch: { via: 'form' },
      });
      await appendEvent(scope, {
        type: 'job.created',
        actor: BY,
        subjectId: jobId,
        jobId,
        payload: { objectiveId: business.objectiveId, stage: 'done' },
        idempotencyKey: `test:team:job:${jobId}`,
        occurredAt: at,
      });
      await scope.tx.insert(schema.jobCompletions).values({
        id: completionId,
        businessId: scope.businessId,
        jobId,
        completedBy: partyActor(business.parties.contractor),
        completedAt: at,
        verdict: sign.verdict,
        ...(sign.verdict === 'not_happy' ? { reason: 'Not finished properly' } : {}),
        nothingToReport: true,
        ...(sign.byCustomer
          ? { customerSignedBy: partyActor(business.parties.customer), customerSignedAt: at }
          : {}),
        validationStatus: sign.byCustomer ? validation : 'awaiting_customer',
      });
      await appendEvent(scope, {
        type: 'job.completed',
        actor: BY,
        subjectId: completionId,
        jobId,
        payload: { jobId, signOff: sign.verdict },
        idempotencyKey: `test:team:completed:${completionId}`,
        occurredAt: at,
      });
    });
  }

  /** A complaint about his work passed to him `daysAgo` before now. */
  async function complaintPassed(daysAgo: number) {
    await withBusiness(t.db, business, (scope) =>
      appendEvent(scope, {
        type: 'turn.complaint_passed',
        actor: BY,
        subjectId: business.inboundTurnId,
        jobId: business.jobId,
        payload: { jobId: business.jobId, contractorPartyId: business.parties.contractor },
        idempotencyKey: `test:team:complaint:${randomUUID()}`,
        occurredAt: daysFromNow(-daysAgo),
      }),
    );
  }

  return { handymanWrites, insuredUntil, completed, complaintPassed };
}
