/**
 * Masked sessions on a database (TECHNICAL-DECISIONS 10, PRD requirement 18): a pool number per job
 * that neither participant already uses, one session per participant per number while open, a grace
 * after the job ends, and a text or call to a pool number naming exactly one session. Drama numbers
 * only; nothing is bought or dialled.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openEnquiryJob } from '@handy-os/desk';
import { createParty } from '@handy-os/identity';
import {
  closeMaskedSession,
  endMaskedSession,
  maskedSessionAt,
  maskedSessionForJob,
  NoPoolNumberError,
  openMaskedSession,
} from './masked-sessions';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const BY = systemActor('test');
const NOW = new Date('2026-10-06T09:00:00Z');
const POOL = ['+447700900501', '+447700900502'];
const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

const person = (name: string) =>
  inFirst((scope) => createParty(scope, { kind: 'person', displayName: name, createdFrom: 'staff', by: BY }));
const jobFor = (customerPartyId: string) =>
  inFirst(async (scope) => (await openEnquiryJob(scope, { customerPartyId, by: BY })).jobId);

describe('a masked session per job (TECHNICAL-DECISIONS 10)', () => {
  it('gives a job a pool number, answers the same one when asked again, and finds it from either side', async () => {
    const customer = await person('Casey Mardle');
    const handyman = await person('Drew Whitlow');
    const jobId = await jobFor(customer);
    const opened = await inFirst((scope) =>
      openMaskedSession(
        scope,
        { jobId, customerPartyId: customer, contractorPartyId: handyman, pool: POOL, by: BY },
        NOW,
      ),
    );
    expect(opened).toMatchObject({ jobId, poolNumber: POOL[0], expiresAt: null });
    const again = await inFirst((scope) =>
      openMaskedSession(
        scope,
        { jobId, customerPartyId: customer, contractorPartyId: handyman, pool: POOL, by: BY },
        NOW,
      ),
    );
    expect(again?.id).toBe(opened!.id);
    expect(
      await inFirst((scope) =>
        maskedSessionAt(scope, { poolNumber: '07700 900501', fromPartyId: customer }, NOW),
      ),
    ).toMatchObject({ id: opened!.id, from: 'customer' });
    expect(
      await inFirst((scope) => maskedSessionAt(scope, { poolNumber: POOL[0]!, fromPartyId: handyman }, NOW)),
    ).toMatchObject({ from: 'handyman' });
    // A stranger texting the pool number reaches nobody.
    const stranger = await person('Morgan Thorne');
    expect(
      await inFirst((scope) => maskedSessionAt(scope, { poolNumber: POOL[0]!, fromPartyId: stranger }, NOW)),
    ).toBeNull();
    const events = await t.admin<{ type: string; payload: Record<string, unknown> }>(
      `select type, payload from events where subject_id = $1 order by seq`,
      [opened!.id],
    );
    expect(events).toEqual([
      {
        type: 'masking.session_opened',
        payload: { jobId, customerPartyId: customer, contractorPartyId: handyman },
      },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/\+?44\s?7700\s?900\d{3}|07700\s?900\d{3}/);
  });

  it('never gives a participant the same number twice while open: a second job of the same customer gets the next', async () => {
    const customer = await person('Riley Brackley');
    const first = await person('Jo Calloway');
    const second = await person('Sam Penrose');
    const one = await inFirst(async (scope) =>
      openMaskedSession(
        scope,
        {
          jobId: await openEnquiryJob(scope, { customerPartyId: customer, by: BY }).then((j) => j.jobId),
          customerPartyId: customer,
          contractorPartyId: first,
          pool: POOL,
          by: BY,
        },
        NOW,
      ),
    );
    const two = await inFirst(async (scope) =>
      openMaskedSession(
        scope,
        {
          jobId: await openEnquiryJob(scope, { customerPartyId: customer, by: BY }).then((j) => j.jobId),
          customerPartyId: customer,
          contractorPartyId: second,
          pool: POOL,
          by: BY,
        },
        NOW,
      ),
    );
    expect([one?.poolNumber, two?.poolNumber]).toEqual(POOL);
    // A third job of the same customer has no free number left in a pool of two.
    await expect(
      inFirst(async (scope) =>
        openMaskedSession(
          scope,
          {
            jobId: await openEnquiryJob(scope, { customerPartyId: customer, by: BY }).then((j) => j.jobId),
            customerPartyId: customer,
            contractorPartyId: first,
            pool: POOL,
            by: BY,
          },
          NOW,
        ),
      ),
    ).rejects.toBeInstanceOf(NoPoolNumberError);
  });

  it('the database refuses a second open session for one person on one pool number', async () => {
    const customer = await person('Alex Thorne');
    const handyman = await person('Jamie Fenwick');
    const a = await jobFor(customer);
    const b = await jobFor(customer);
    await inFirst((scope) =>
      openMaskedSession(
        scope,
        { jobId: a, customerPartyId: customer, contractorPartyId: handyman, pool: ['+447700900511'], by: BY },
        NOW,
      ),
    );
    const error = await failure(
      inFirst(async (scope) => {
        const id = randomUUID();
        await scope.tx.insert(schema.maskedSessions).values({
          id,
          businessId: scope.businessId,
          jobId: b,
          poolNumber: '+447700900511',
          customerPartyId: customer,
          contractorPartyId: handyman,
          state: 'open',
        });
        await appendEvent(scope, {
          type: 'masking.session_opened',
          actor: BY,
          subjectId: id,
          payload: { jobId: b, customerPartyId: customer, contractorPartyId: handyman },
          idempotencyKey: `test:${id}`,
        });
      }),
    );
    expect(String(error)).toMatch(/masked_sessions_open_(customer|contractor)_key|unique/);
  });

  it('keeps relaying for the grace after the job ends, then stops and frees the number', async () => {
    const customer = await person('Charlie Ashdown');
    const handyman = await person('Robin Mardle');
    const jobId = await jobFor(customer);
    const pool = ['+447700900521'];
    await inFirst((scope) =>
      openMaskedSession(
        scope,
        { jobId, customerPartyId: customer, contractorPartyId: handyman, pool, by: BY },
        NOW,
      ),
    );
    const ended = await inFirst((scope) => endMaskedSession(scope, { jobId, graceDays: 7, by: BY }, NOW));
    expect(ended?.expiresAt).toEqual(new Date('2026-10-13T09:00:00Z'));
    const sixDays = new Date('2026-10-12T09:00:00Z');
    expect(await inFirst((scope) => maskedSessionForJob(scope, jobId, sixDays))).not.toBeNull();
    const eightDays = new Date('2026-10-14T09:00:00Z');
    expect(await inFirst((scope) => maskedSessionForJob(scope, jobId, eightDays))).toBeNull();
    expect(
      await inFirst((scope) =>
        maskedSessionAt(scope, { poolNumber: pool[0]!, fromPartyId: customer }, eightDays),
      ),
    ).toBeNull();
    // The customer's next job may be given the same number once the old session has expired.
    const next = await jobFor(customer);
    const reused = await inFirst((scope) =>
      openMaskedSession(
        scope,
        { jobId: next, customerPartyId: customer, contractorPartyId: handyman, pool, by: BY },
        eightDays,
      ),
    );
    expect(reused?.poolNumber).toBe(pool[0]);
    expect(
      await t.admin(`select state, closed_reason from masked_sessions where job_id = $1`, [jobId]),
    ).toEqual([{ state: 'closed', closed_reason: 'expired' }]);
  });

  it('closes at once when the handyman lets the job go, and a new handyman gets a session of his own', async () => {
    const customer = await person('Casey Penrose');
    const first = await person('Drew Ashdown');
    const second = await person('Jo Thorne');
    const jobId = await jobFor(customer);
    const pool = ['+447700900531', '+447700900532'];
    await inFirst((scope) =>
      openMaskedSession(
        scope,
        { jobId, customerPartyId: customer, contractorPartyId: first, pool, by: BY },
        NOW,
      ),
    );
    expect(
      await inFirst((scope) => closeMaskedSession(scope, { jobId, reason: 'released', by: BY }, NOW)),
    ).toBe(true);
    expect(
      await inFirst((scope) => maskedSessionAt(scope, { poolNumber: pool[0]!, fromPartyId: first }, NOW)),
    ).toBeNull();
    const replaced = await inFirst((scope) =>
      openMaskedSession(
        scope,
        { jobId, customerPartyId: customer, contractorPartyId: second, pool, preferred: pool[0], by: BY },
        NOW,
      ),
    );
    // The customer keeps the number she was shown for the job.
    expect(replaced?.poolNumber).toBe(pool[0]);
  });

  it('with an empty pool nothing is masked, and each business sees only its own sessions', async () => {
    const customer = await person('Morgan Whitlow');
    const handyman = await person('Sam Brackley');
    const jobId = await jobFor(customer);
    expect(
      await inFirst((scope) =>
        openMaskedSession(
          scope,
          { jobId, customerPartyId: customer, contractorPartyId: handyman, pool: [], by: BY },
          NOW,
        ),
      ),
    ).toBeNull();
    expect(
      await withBusiness(t.db, seeded.second, (scope) =>
        maskedSessionAt(scope, { poolNumber: POOL[0]!, fromPartyId: customer }, NOW),
      ),
    ).toBeNull();
  });
});
