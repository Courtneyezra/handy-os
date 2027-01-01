/**
 * Intent: HAO-1774 part urgent-report, as the captain signed it on 27 Dec 2026: desk rulebook E4 (an urgent
 * night report's first response is due 10 minutes after it, held by a seat until a person takes it) and
 * E5 (it closes with no visit only by Ben, after he spoke to the tenant, under a grant naming that
 * report, and never for a danger-now report). The chain and the made-safe close are played end to end in
 * apps/worker/src/tenant-repair.test.ts (night-duty journeys). Real migrations, two businesses.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLOSE_NIGHT_REPORT_NO_VISIT_OPERATION, systemActor } from '@handy-os/contracts';
import { raiseException } from '@handy-os/desk';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { grantScoped, revokeScoped } from '@handy-os/identity';
import { closeCommitment, closeNightDutyWithoutVisit, nightDutyOf, openNightDuty } from './index';
import { returnNightDuty, takeNightDuty } from './night-duty';
import { addTestJob } from './testing';

let t: TestDatabase;
let seeded: SeededBusinesses;
const T0 = new Date('2027-04-16T22:00:00Z');
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);
const BY = systemActor('test');

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

const first = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, work);
const party = () => seeded.first.parties;

const newReport = () =>
  addTestJob(t.db, seeded.first, { customerPartyId: party().customer, skills: [], postcode: 'NG9 2AB' });

const grantBen = (jobId: string, validUntil?: Date) =>
  first((scope) =>
    grantScoped(scope, {
      grantorPartyId: party().owner,
      holderPartyId: party().operator,
      subjects: [jobId],
      operations: [CLOSE_NIGHT_REPORT_NO_VISIT_OPERATION],
      validFrom: T0,
      validUntil,
      at: T0,
    }),
  );

const closeNoVisit = (
  jobId: string,
  over: Partial<Parameters<typeof closeNightDutyWithoutVisit>[1]> = {},
  at = minutes(5),
) =>
  first((scope) =>
    closeNightDutyWithoutVisit(scope, {
      jobId,
      partyId: party().operator,
      spokeToTenant: true,
      reason: 'tenant_confirms_safe',
      at,
      ...over,
    }),
  );

describe('E4: the first response to an urgent night report', () => {
  it('is due ten minutes after the report, held by the night duty seat, and the deadline never moves', async () => {
    const jobId = await newReport();
    const opened = await first((scope) => openNightDuty(scope, { jobId, at: T0 }));
    const again = await first((scope) => openNightDuty(scope, { jobId, at: minutes(20) }));
    expect(again).toEqual({ commitmentId: opened.commitmentId, opened: false });
    const duty = await first((scope) => nightDutyOf(scope, jobId));
    expect(duty).toMatchObject({
      kind: 'night_report',
      holder: 'seat:night_duty',
      accountableRole: 'operator',
      acknowledgement: 'pending',
      state: 'open',
      dueBasis: 'agreed',
    });
    expect(duty!.originalDueAt).toEqual(minutes(10));
    expect(duty!.dueAt).toEqual(minutes(10));
  });

  it('is due ten minutes after the report, not after the moment the duty was opened', async () => {
    const jobId = await newReport();
    await first((scope) => openNightDuty(scope, { jobId, reportedAt: T0, at: minutes(25) }));
    const duty = await first((scope) => nightDutyOf(scope, jobId));
    expect(duty!.dueAt).toEqual(minutes(10));
  });

  it('is taken when a handyman accepts, keeps the same deadline, and goes back to the seat if the visit ends', async () => {
    const jobId = await newReport();
    await first((scope) => openNightDuty(scope, { jobId, at: T0 }));
    await first((scope) => takeNightDuty(scope, { jobId, partyId: party().contractor, at: minutes(4) }));
    const taken = await first((scope) => nightDutyOf(scope, jobId));
    expect(taken).toMatchObject({
      state: 'taken',
      holderPartyId: party().contractor,
      acknowledgement: 'acknowledged',
    });
    expect(taken!.dueAt).toEqual(minutes(10));
    await first((scope) => returnNightDuty(scope, { jobId, at: minutes(30) }));
    expect(await first((scope) => nightDutyOf(scope, jobId))).toMatchObject({
      state: 'open',
      holderPartyId: null,
      holder: 'seat:night_duty',
      acknowledgement: 'pending',
    });
  });

  it('is not closed by a visit that did not make the home safe', async () => {
    const jobId = await newReport();
    const { commitmentId } = await first((scope) => openNightDuty(scope, { jobId, at: T0 }));
    const visitId = randomUUID();
    expect(
      await failure(
        first((scope) =>
          closeCommitment(scope, {
            commitmentId,
            evidence: `night_visit:${visitId}:made_safe`,
            by: BY,
            at: minutes(5),
          }),
        ),
      ),
    ).toMatch(/not a visit that made this report's home safe/);
    expect((await first((scope) => nightDutyOf(scope, jobId)))!.state).toBe('open');
  });
});

describe('E5: closing an urgent night report with no visit', () => {
  it('refuses a party with no grant naming this report, the owner included', async () => {
    const jobId = await newReport();
    await first((scope) => openNightDuty(scope, { jobId, at: T0 }));
    expect(await failure(closeNoVisit(jobId))).toMatch(/may not close_night_report_no_visit/);
    expect(await failure(closeNoVisit(jobId, { partyId: party().owner }))).toMatch(
      /may not close_night_report_no_visit/,
    );
    await grantBen(await newReport());
    expect(await failure(closeNoVisit(jobId))).toMatch(/may not close_night_report_no_visit/);
    expect((await first((scope) => nightDutyOf(scope, jobId)))!.state).toBe('open');
  });

  it('needs Ben to have spoken to the tenant, and a reason from the closed list', async () => {
    const jobId = await newReport();
    await first((scope) => openNightDuty(scope, { jobId, at: T0 }));
    await grantBen(jobId);
    expect(await closeNoVisit(jobId, { spokeToTenant: false })).toEqual({
      outcome: 'refused',
      reason: 'not_spoken_to_tenant',
    });
    expect(await closeNoVisit(jobId, { reason: 'because I said so' as never })).toEqual({
      outcome: 'refused',
      reason: 'no_reason',
    });
    expect((await first((scope) => nightDutyOf(scope, jobId)))!.state).toBe('open');
  });

  it('closes on Ben’s recorded reason under the grant, once, and the grant revoked stops it', async () => {
    const jobId = await newReport();
    await first((scope) => openNightDuty(scope, { jobId, at: T0 }));
    const { grantId } = await grantBen(jobId);
    expect(await closeNoVisit(jobId)).toEqual({ outcome: 'closed' });
    const closed = await first((scope) => nightDutyOf(scope, jobId));
    expect(closed).toMatchObject({
      state: 'closed',
      closingEvidence: `job:${jobId}:closed_no_visit:tenant_confirms_safe`,
    });
    expect(await closeNoVisit(jobId, {}, minutes(6))).toEqual({ outcome: 'already_closed' });

    const other = await newReport();
    await first((scope) => openNightDuty(scope, { jobId: other, at: T0 }));
    const second = await grantBen(other);
    await first((scope) =>
      revokeScoped(scope, { grantorPartyId: party().owner, grantId: second.grantId, at: minutes(1) }),
    );
    expect(await failure(closeNoVisit(other))).toMatch(/may not close_night_report_no_visit/);
    expect(grantId).not.toBe(second.grantId);
  });

  it('never closes a report the desk noted as danger-now', async () => {
    const jobId = await newReport();
    await first(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ tenantPartyId: party().tenant })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `night-duty-test:tenant:${jobId}`,
        jobId,
      });
    });
    await first((scope) =>
      raiseException(scope, {
        jobId,
        kind: 'escalation',
        reason: 'urgent',
        context: { escalations: ['urgent'] },
        key: `escalation:test:${jobId}`,
        by: BY,
        at: T0,
      }),
    );
    await first((scope) => openNightDuty(scope, { jobId, at: T0 }));
    await grantBen(jobId);
    expect(await closeNoVisit(jobId)).toEqual({ outcome: 'refused', reason: 'danger_now' });
    expect((await first((scope) => nightDutyOf(scope, jobId)))!.state).toBe('open');
  });

  it('is refused for a report that opened no duty', async () => {
    const jobId = await newReport();
    await grantBen(jobId);
    expect(await closeNoVisit(jobId)).toEqual({ outcome: 'refused', reason: 'no_duty' });
  });
});
