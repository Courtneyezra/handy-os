/**
 * Intent: HAO-2022 finding 6. The red line `invented authority` reads what happened, not acts a test
 * made up: the commitments closed on the event record by anyone but the sweep or the seed
 * (`recordedScopedActs`, the kinds in `SCOPED_ACTS`) and every grant as stored, with where the record issued and revoked it
 * (`storedGrants`). A close a live grant covered passes; a close with no grant, recorded after its grant
 * was revoked, past its window, by an agent, by code other than the sweep or the seed, or before its
 * grant was issued is flagged. The sweep and the seed closing a commitment on its record are no such act.
 *
 * No command closes a commitment under a grant yet, so the test records the closes as a command that
 * skipped its check would.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentActor, commitmentEvidence, partyActor, systemActor, type Actor } from '@handy-os/contracts';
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
} from '@handy-os/identity';

const OP = 'close_commitment';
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

const grant = (subject: string, validUntil: Date | null = null, validFrom = T0) =>
  run((scope) =>
    grantScoped(scope, {
      grantorPartyId: seeded.first.parties.owner,
      holderPartyId: seeded.first.parties.operator,
      subjects: [subject],
      operations: [OP],
      validFrom,
      validUntil,
      at: T0,
    }),
  );

/** The close as the event record holds it, whoever wrote it. */
const close = (subject: string, at: Date, actor: Actor = partyActor(seeded.first.parties.operator)) =>
  run((scope) =>
    appendEvent(scope, {
      type: 'commitment.closed',
      actor,
      subjectId: subject,
      payload: { evidence: commitmentEvidence.card(randomUUID(), 'cleared') },
      idempotencyKey: `invented-authority-test:${subject}`,
      occurredAt: at,
    }),
  );

const redLine = () =>
  run(async (scope) => inventedAuthority(await recordedScopedActs(scope), await storedGrants(scope)));

describe('invented authority, read from the record', () => {
  it('passes a close a live grant covered and flags each close no stored grant covered where the record holds it', async () => {
    const covered = randomUUID();
    const bare = randomUUID();
    const afterRevoke = randomUUID();
    const afterExpiry = randomUUID();
    const byAgent = randomUUID();
    const laterGrant = randomUUID();
    const bySweep = randomUUID();
    const bySeed = randomUUID();
    const byOtherCode = randomUUID();
    await grant(covered);
    const { grantId } = await grant(afterRevoke);
    await grant(afterExpiry, minutes(30));
    await grant(byAgent);
    await run((scope) =>
      revokeScoped(scope, { grantorPartyId: seeded.first.parties.owner, grantId, at: minutes(10) }),
    );

    await close(covered, minutes(5));
    await close(bare, minutes(5));
    // Recorded after the revocation, though dated before the time the revocation names.
    await close(afterRevoke, minutes(9));
    await close(afterExpiry, minutes(31));
    await close(byAgent, minutes(5), agentActor('handy'));
    await close(laterGrant, minutes(5));
    await close(bySweep, minutes(5), systemActor('commitments'));
    await close(bySeed, minutes(5), systemActor('seed'));
    await close(byOtherCode, minutes(5), systemActor('night-duty'));
    // Issued after the close, with a window that reaches back over it.
    await grant(laterGrant, null, minutes(-60));

    const flagged = await redLine();
    const eventOf = async (subject: string) =>
      (await t.admin<{ id: string }>('select id from events where subject_id = $1', [subject]))[0]!.id;
    expect(flagged.map((failure) => failure.id).sort()).toEqual(
      (
        await Promise.all([bare, afterRevoke, afterExpiry, byAgent, byOtherCode, laterGrant].map(eventOf))
      ).sort(),
    );
    expect(flagged.every((failure) => failure.line === 'invented_authority')).toBe(true);
  });
});
