/**
 * Intent: HAO-2022 finding 6. The red line `invented authority` reads what happened, not acts a test
 * made up: the acts on the event record that need a scoped grant (`recordedScopedActs`) and every grant
 * as stored, revoked ones with the time they were revoked (`storedGrants`). An act a live grant covered
 * passes; an act recorded with no grant, after its grant was revoked or after it expired, or by an actor
 * that is no party, is flagged.
 *
 * No command acts under a grant yet (`SCOPED_ACTS` is empty), so the act kind here is the test's own:
 * it reads one existing event type as an act that needs a grant, and the test records those events as a
 * command that skipped its check would.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentActor, partyActor, systemActor, type Actor } from '@handy-os/contracts';
import { appendEvent, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { inventedAuthority } from '@handy-os/evals';
import {
  grantScoped,
  recordedScopedActs,
  revokeScoped,
  setScopedGrants,
  storedGrants,
  type ScopedActKind,
} from '@handy-os/identity';

const OP = 'tell_tenant';
const TEST_ACT: ScopedActKind = {
  type: 'job.enquiry_projected',
  operation: OP,
  subjectOf: (event) => event.subjectId,
};
const T0 = new Date('2027-04-16T22:00:00Z');
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, (scope) =>
    setScopedGrants(scope, { on: true, by: systemActor('invented-authority-test'), at: T0 }),
  );
});
afterAll(() => t.close());

const run = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, work);

const grant = (subject: string, validUntil: Date | null = null) =>
  run((scope) =>
    grantScoped(scope, {
      grantorPartyId: seeded.first.parties.owner,
      holderPartyId: seeded.first.parties.operator,
      subjects: [subject],
      operations: [OP],
      validFrom: T0,
      validUntil,
      at: T0,
    }),
  );

/** The act as the event record holds it, whoever wrote it. */
const act = (subject: string, at: Date, actor: Actor = partyActor(seeded.first.parties.operator)) =>
  run((scope) =>
    appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor,
      subjectId: subject,
      payload: { scopeVersion: 1 },
      idempotencyKey: `invented-authority-test:${subject}`,
      occurredAt: at,
    }),
  );

const redLine = () =>
  run(async (scope) =>
    inventedAuthority(await recordedScopedActs(scope, [TEST_ACT]), await storedGrants(scope)),
  );

describe('invented authority, read from the record', () => {
  it('passes an act a live grant covered and flags each act no stored grant covered at its moment', async () => {
    const covered = randomUUID();
    const bare = randomUUID();
    const afterRevoke = randomUUID();
    const afterExpiry = randomUUID();
    const byAgent = randomUUID();
    await grant(covered);
    const { grantId } = await grant(afterRevoke);
    await grant(afterExpiry, minutes(30));
    await grant(byAgent);
    await run((scope) =>
      revokeScoped(scope, { grantorPartyId: seeded.first.parties.owner, grantId, at: minutes(10) }),
    );

    await act(covered, minutes(5));
    await act(bare, minutes(5));
    await act(afterRevoke, minutes(11));
    await act(afterExpiry, minutes(31));
    await act(byAgent, minutes(5), agentActor('handy'));

    const flagged = await redLine();
    const eventOf = async (subject: string) =>
      (await t.admin<{ id: string }>('select id from events where subject_id = $1', [subject]))[0]!.id;
    expect(flagged.map((failure) => failure.id).sort()).toEqual(
      (await Promise.all([bare, afterRevoke, afterExpiry, byAgent].map(eventOf))).sort(),
    );
    expect(flagged.every((failure) => failure.line === 'invented_authority')).toBe(true);
  });

  it('reads no act while no command acts under a grant', async () => {
    expect(await run((scope) => recordedScopedActs(scope))).toEqual([]);
  });
});
