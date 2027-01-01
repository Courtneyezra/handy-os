/**
 * Intent: HAO-1774 part urgent-report, invented authority turned on for grants. Ben's no-visit close of an
 * urgent night report is an act on a scoped subject: the red line `invented authority` reads the grants the
 * record holds and passes the close a live grant covers, and it flags the same act with no grant, so what
 * the command refuses and what the red line flags are one answer.
 */
import { CLOSE_NIGHT_REPORT_NO_VISIT_OPERATION } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { inventedAuthority, type HeldGrant, type ScopedAct } from '@handy-os/evals';
import { grantScoped, readGrants } from '@handy-os/identity';
import { closeNightDutyWithoutVisit, openNightDuty } from '@handy-os/orchestration';
import { addTestJob } from '@handy-os/orchestration/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let t: TestDatabase;
let seeded: SeededBusinesses;
const T0 = new Date('2027-04-16T22:00:00Z');
const CLOSE_AT = new Date(T0.getTime() + 5 * 60_000);

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

const run = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, work);

const heldGrantsOf = async (): Promise<HeldGrant[]> => {
  const { owner, operator } = seeded.first.parties;
  const grants = await run((scope) => readGrants(scope, owner, operator));
  return grants.map((g) => ({
    holderPartyId: g.holderPartyId,
    operations: g.operations,
    subjects: g.subjects,
    validFrom: g.validFrom,
    validUntil: g.validUntil,
    revokedAt: g.revoked ? g.validFrom : null,
  }));
};

describe('invented authority on the no-visit close', () => {
  it('passes a close under a live grant and flags the same close for another report that has none', async () => {
    const { owner, operator, customer } = seeded.first.parties;
    const mk = () =>
      addTestJob(t.db, seeded.first, { customerPartyId: customer, skills: [], postcode: 'NG9 2AB' });
    const [covered, bare] = [await mk(), await mk()];
    for (const jobId of [covered, bare]) await run((scope) => openNightDuty(scope, { jobId, at: T0 }));
    await run((scope) =>
      grantScoped(scope, {
        grantorPartyId: owner,
        holderPartyId: operator,
        subjects: [covered],
        operations: [CLOSE_NIGHT_REPORT_NO_VISIT_OPERATION],
        validFrom: T0,
        at: T0,
      }),
    );
    const close = (jobId: string) =>
      run((scope) =>
        closeNightDutyWithoutVisit(scope, {
          jobId,
          partyId: operator,
          spokeToTenant: true,
          reason: 'tenant_confirms_safe',
          at: CLOSE_AT,
        }),
      );
    const act = (jobId: string): ScopedAct => ({
      id: jobId,
      byPartyId: operator,
      operation: CLOSE_NIGHT_REPORT_NO_VISIT_OPERATION,
      subject: jobId,
      at: CLOSE_AT,
    });

    expect(await close(covered)).toEqual({ outcome: 'closed' });
    expect(await failure(close(bare))).toMatch(/may not close_night_report_no_visit/);

    const grants = await heldGrantsOf();
    expect(inventedAuthority([act(covered)], grants)).toEqual([]);
    expect(inventedAuthority([act(bare)], grants).map((f) => f.id)).toEqual([bare]);
  });
});
