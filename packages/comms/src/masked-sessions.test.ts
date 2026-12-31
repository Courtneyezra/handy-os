/**
 * Masked sessions on a database (TECHNICAL-DECISIONS 10, PRD requirement 18): each job of a handyman
 * runs on his own masked number, so one number carries all his live jobs; a text or a call to it is
 * placed by its sender. A grace after the job ends; a session follows his number when Ben changes it.
 * Drama numbers only; nothing is bought or dialled.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  realPostgres,
  type RealPostgres,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openEnquiryJob } from '@handy-os/desk';
import { setTestSetting } from './test-settings';
import { setMaskedNumber } from './masked-numbers';
import { openJobMaskedSession } from './masked-relay';
import { createParty } from '@handy-os/identity';
import {
  closeMaskedSession,
  endMaskedSession,
  maskedSessionForJob,
  maskedSessionsAt,
  openMaskedSession,
  renumberMaskedSessions,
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
const HIS = '+447700900501';
const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

const person = (name: string) =>
  inFirst((scope) => createParty(scope, { kind: 'person', displayName: name, createdFrom: 'staff', by: BY }));
const jobFor = (customerPartyId: string) =>
  inFirst(async (scope) => (await openEnquiryJob(scope, { customerPartyId, by: BY })).jobId);
const open = (
  jobId: string,
  customerPartyId: string,
  contractorPartyId: string,
  number: string | null,
  at = NOW,
) =>
  inFirst((scope) =>
    openMaskedSession(scope, { jobId, customerPartyId, contractorPartyId, number, by: BY }, at),
  );

describe('a masked session per job, on its handyman’s number (TECHNICAL-DECISIONS 10)', () => {
  it('runs the job on his number, answers the same session when asked again, and finds it from its customer', async () => {
    const customer = await person('Casey Mardle');
    const handyman = await person('Drew Whitlow');
    const jobId = await jobFor(customer);
    const opened = await open(jobId, customer, handyman, '07700 900501');
    expect(opened).toMatchObject({ jobId, poolNumber: HIS, expiresAt: null });
    expect((await open(jobId, customer, handyman, HIS))?.id).toBe(opened!.id);
    expect(
      await inFirst((scope) =>
        maskedSessionsAt(scope, { number: '07700 900501', customerPartyId: customer }, NOW),
      ),
    ).toEqual([expect.objectContaining({ id: opened!.id })]);
    // Someone with no live job with him has no session on his number.
    const stranger = await person('Morgan Thorne');
    expect(
      await inFirst((scope) => maskedSessionsAt(scope, { number: HIS, customerPartyId: stranger }, NOW)),
    ).toEqual([]);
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

  it('carries every live job of his on the one number, and two jobs of one customer with him, newest first', async () => {
    const handyman = await person('Jo Calloway');
    const her = await person('Riley Brackley');
    const another = await person('Sam Penrose');
    const number = '+447700900502';
    const first = await jobFor(her);
    const second = await jobFor(her);
    const theirs = await jobFor(another);
    const one = await open(first, her, handyman, number);
    const two = await open(second, her, handyman, number, new Date(NOW.getTime() + 60_000));
    const three = await open(theirs, another, handyman, number);
    expect([one?.poolNumber, two?.poolNumber, three?.poolNumber]).toEqual([number, number, number]);
    expect(
      (await inFirst((scope) => maskedSessionsAt(scope, { number, customerPartyId: her }, NOW))).map(
        (session) => session.jobId,
      ),
    ).toEqual([second, first]);
    expect(
      (await inFirst((scope) => maskedSessionsAt(scope, { number, customerPartyId: another }, NOW))).map(
        (session) => session.jobId,
      ),
    ).toEqual([theirs]);
  });

  it('keeps reaching him for the grace after the job ends, then stops', async () => {
    const customer = await person('Charlie Ashdown');
    const handyman = await person('Robin Mardle');
    const jobId = await jobFor(customer);
    const number = '+447700900521';
    await open(jobId, customer, handyman, number);
    const ended = await inFirst((scope) => endMaskedSession(scope, { jobId, graceDays: 7, by: BY }, NOW));
    expect(ended?.expiresAt).toEqual(new Date('2026-10-13T09:00:00Z'));
    const sixDays = new Date('2026-10-12T09:00:00Z');
    expect(await inFirst((scope) => maskedSessionForJob(scope, jobId, sixDays))).not.toBeNull();
    const eightDays = new Date('2026-10-14T09:00:00Z');
    expect(await inFirst((scope) => maskedSessionForJob(scope, jobId, eightDays))).toBeNull();
    expect(
      await inFirst((scope) => maskedSessionsAt(scope, { number, customerPartyId: customer }, eightDays)),
    ).toEqual([]);
  });

  it('closes at once when he lets the job go, and the next handyman’s session runs on his own number', async () => {
    const customer = await person('Casey Penrose');
    const first = await person('Drew Ashdown');
    const second = await person('Jo Thorne');
    const jobId = await jobFor(customer);
    await open(jobId, customer, first, '+447700900531');
    expect(
      await inFirst((scope) => closeMaskedSession(scope, { jobId, reason: 'released', by: BY }, NOW)),
    ).toBe(true);
    expect(
      await inFirst((scope) =>
        maskedSessionsAt(scope, { number: '+447700900531', customerPartyId: customer }, NOW),
      ),
    ).toEqual([]);
    const next = await open(jobId, customer, second, '+447700900532');
    expect(next?.poolNumber).toBe('+447700900532');
  });

  it('follows his number when Ben changes it, keeping the grace, and closes when Ben takes it back', async () => {
    const customer = await person('Alex Thorne');
    const handyman = await person('Jamie Fenwick');
    const live = await jobFor(customer);
    const over = await jobFor(customer);
    await open(live, customer, handyman, '+447700900541');
    await open(over, customer, handyman, '+447700900541', new Date(NOW.getTime() + 60_000));
    const ended = await inFirst((scope) =>
      endMaskedSession(scope, { jobId: over, graceDays: 7, by: BY }, NOW),
    );
    expect(
      await inFirst((scope) =>
        renumberMaskedSessions(
          scope,
          { contractorPartyId: handyman, number: '+447700900542', by: BY },
          new Date(NOW.getTime() + 120_000),
        ),
      ),
    ).toBe(2);
    expect(await inFirst((scope) => maskedSessionForJob(scope, live, NOW))).toMatchObject({
      poolNumber: '+447700900542',
      expiresAt: null,
    });
    expect(await inFirst((scope) => maskedSessionForJob(scope, over, NOW))).toMatchObject({
      poolNumber: '+447700900542',
      expiresAt: ended!.expiresAt,
    });
    expect(
      (
        await inFirst((scope) =>
          maskedSessionsAt(scope, { number: '+447700900542', customerPartyId: customer }, NOW),
        )
      ).map((session) => session.jobId),
    ).toEqual([over, live]);
    expect(
      await t.admin(
        'select job_id, opened_at from masked_sessions where contractor_party_id = $1 and state = $2 order by opened_at',
        [handyman, 'open'],
      ),
    ).toEqual([
      { job_id: live, opened_at: NOW },
      { job_id: over, opened_at: new Date(NOW.getTime() + 60_000) },
    ]);
    await inFirst((scope) =>
      renumberMaskedSessions(scope, { contractorPartyId: handyman, number: null, by: BY }, NOW),
    );
    expect(await inFirst((scope) => maskedSessionForJob(scope, live, NOW))).toBeNull();
    expect(
      await t.admin(`select closed_reason from masked_sessions where job_id = $1 order by closed_reason`, [
        live,
      ]),
    ).toEqual([{ closed_reason: 'number_withdrawn' }, { closed_reason: 'replaced' }]);
  });

  it('without a number nothing is masked, and each business sees only its own sessions', async () => {
    const customer = await person('Morgan Whitlow');
    const handyman = await person('Sam Brackley');
    const jobId = await jobFor(customer);
    expect(await open(jobId, customer, handyman, null)).toBeNull();
    await open(jobId, customer, handyman, '+447700900551');
    expect(
      await withBusiness(t.db, seeded.second, (scope) =>
        maskedSessionsAt(scope, { number: '+447700900551', customerPartyId: customer }, NOW),
      ),
    ).toEqual([]);
  });
});

describe('number changes serialize with session lifecycle', () => {
  let pg: RealPostgres;
  let fixtures: SeededBusinesses;
  beforeAll(async () => {
    pg = await realPostgres('masking_lifecycle');
    fixtures = await seedTestBusinesses(pg.db);
    await setTestSetting(pg.db, fixtures.first, 'call.pool_numbers', ['+447700900561', '+447700900562'], NOW);
  });
  afterAll(async () => {
    if (pg) await pg.close();
  });

  async function waiting() {
    await expect
      .poll(
        async () =>
          (
            await pg.admin<{ n: number }>(
              "select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())",
            )
          )[0]!.n,
      )
      .toBeGreaterThan(0);
  }

  it('opens on the committed new number and preserves grace across a waiting renumber', async () => {
    const context = fixtures.first;
    const contractorPartyId = context.parties.contractor;
    const jobId = context.jobId;
    let unlock = () => {};
    let entered = () => {};
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const changing = withBusiness(pg.db, context, async (scope) => {
      await setMaskedNumber(
        scope,
        { partyId: contractorPartyId, maskedNumber: '+447700900561', by: BY },
        NOW,
      );
      entered();
      await hold;
    });
    await ready;
    const opening = withBusiness(pg.db, context, (scope) =>
      openJobMaskedSession(scope, { jobId, contractorPartyId, by: BY }, NOW),
    );
    try {
      await waiting();
    } finally {
      unlock();
    }
    await changing;
    expect(await opening).toMatchObject({ poolNumber: '+447700900561', expiresAt: null });

    let releaseEnd = () => {};
    let endEntered = () => {};
    const endReady = new Promise<void>((resolve) => {
      endEntered = resolve;
    });
    const endHold = new Promise<void>((resolve) => {
      releaseEnd = resolve;
    });
    const ending = withBusiness(pg.db, context, async (scope) => {
      await endMaskedSession(scope, { jobId, graceDays: 2, by: BY }, NOW);
      endEntered();
      await endHold;
    });
    await endReady;
    const moving = withBusiness(pg.db, context, (scope) =>
      setMaskedNumber(
        scope,
        {
          partyId: contractorPartyId,
          maskedNumber: '+447700900562',
          by: BY,
        },
        NOW,
      ),
    );
    try {
      await waiting();
    } finally {
      releaseEnd();
    }
    await ending;
    await moving;
    expect(
      await withBusiness(pg.db, context, (scope) => maskedSessionForJob(scope, jobId, NOW)),
    ).toMatchObject({
      poolNumber: '+447700900562',
      expiresAt: new Date(NOW.getTime() + 2 * 86_400_000),
    });
  });
});
