/**
 * The desk queue's claim while a deploy migrates the database, on a real PostgreSQL server: lock
 * waits between sessions are what PGlite cannot host. Migrations run in one transaction while the
 * previous worker still serves (docs/deploy.md), so the claim must wait for one, never deadlock with
 * it: a deadlocked claim fails its pass and the customer's message waits for the next.
 *
 * Seen in production: a release that added a table changed the events table's subject check, then
 * re-applied every table's guards. The claim held event_outbox and waited on events, and PostgreSQL
 * ended it as a deadlock (40P01). Everyone here is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  boundedScope,
  composerWrites,
  FakeModelClient,
  routerReading,
  scopingReading,
} from '@handy-os/agents/testing';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { runDeskQueue } from './desk-queue';
import { deskFor } from './desk-worker';

let t: RealPostgres;
let business: SeededBusiness;
const providers = createFakeProviders();
beforeAll(async () => {
  t = await realPostgres();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(async () => {
  await t?.close();
});

const T0 = new Date('2026-10-15T10:00:00Z');
const now = () => T0;
const REPLY = "What's the postcode?";
const model = {
  client: new FakeModelClient({
    router: () => routerReading(),
    specialist: () =>
      scopingReading({
        facts: [{ key: 'job_type', value: 'leaking kitchen tap' }],
        answeredSubjects: ['job'],
        assessment: {
          ...boundedScope,
          decision: 'ask_one_question',
          unknowns: [{ key: 'postcode', detail: 'full postcode', affects: ['price'] }],
        },
      }),
    composer: () => composerWrites(REPLY),
  }),
};

let serial = 310;
async function inboundTurn(): Promise<{ phone: string; turnId: string }> {
  await t.admin("update event_outbox set status='delivered' where topic='desk.inbound' and status='pending'");
  const phone = `+447700900${serial++}`;
  const lead = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: phone,
      to: business.businessPhone,
      body: 'My kitchen tap is leaking.',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (lead.outcome !== 'recorded') throw new Error(lead.outcome);
  return { phone, turnId: lead.turnId };
}

/** A transaction of its own, as the database owner the migrator connects as. */
async function session() {
  const client = await t.pool.connect();
  await client.query('begin');
  const [{ pid }] = (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows as [
    { pid: number },
  ];
  return {
    pid,
    run: async (statement: string) => {
      await client.query(statement);
    },
    end: async (how: 'commit' | 'rollback') => {
      try {
        await client.query(how);
      } finally {
        client.release();
      }
    },
  };
}

/** Resolves once some session is waiting on a lock the given backend holds. */
async function waitingOn(pid: number) {
  await expect
    .poll(
      async () =>
        (
          await t.admin<{ waiting: number }>(
            'select count(*)::integer as waiting from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
            [pid],
          )
        )[0]!.waiting,
      { timeout: 10_000, interval: 25 },
    )
    .toBeGreaterThan(0);
}

/** One pass over the desk's queue, the desk answering through the fake model and providers. */
function pass() {
  return runDeskQueue(t.db, business, {
    desk: deskFor(t.db, business, { providers, now, desk: model }),
    now,
    quietMs: 0,
  });
}

function answered(phone: string) {
  return providers.messaging.sent.filter((m) => m.to === phone).map((m) => m.body);
}

it('answers a message claimed while a migration that adds a table holds events and re-applies the guards', async () => {
  const { phone, turnId } = await inboundTurn();
  providers.messaging.sent.length = 0;
  const [check] = await t.admin<{ definition: string }>(
    "select pg_get_constraintdef(oid) as definition from pg_constraint where conname = 'events_subject_table_check'",
  );
  // The statements of a migration that adds a table, in its order: the events check is dropped and
  // put back with the new table in it, then 'SELECT handy_apply_guards();' guards every table.
  const migrating = await session();
  await migrating.run('alter table events drop constraint events_subject_table_check');
  await migrating.run(`alter table events add constraint events_subject_table_check ${check!.definition}`);
  const passing = pass();
  await waitingOn(migrating.pid);
  const [{ turns }] = await Promise.all([
    passing,
    migrating.run('select handy_apply_guards()').finally(() => migrating.end('commit')),
  ]);
  expect(turns).toEqual([{ turnId, outcome: expect.objectContaining({ outcome: 'handled' }) as unknown }]);
  expect(answered(phone)).toEqual([REPLY]);
});

it('answers a message claimed while a migration re-applying the guards is held on the events table or its outbox', async () => {
  const { phone, turnId } = await inboundTurn();
  providers.messaging.sent.length = 0;
  // An uncommitted grant on both tables holds the sweep just after it locks whichever of the two it
  // takes first, while it waits to update that table's catalog row: the moment a claim can arrive.
  const holder = await session();
  await holder.run('grant select on events, event_outbox to handy_app');
  const migrating = await session();
  const sweeping = migrating.run('select handy_apply_guards()');
  await waitingOn(holder.pid);
  const passing = pass();
  await waitingOn(migrating.pid);
  await holder.end('rollback');
  const [{ turns }] = await Promise.all([passing, sweeping.finally(() => migrating.end('commit'))]);
  expect(turns).toEqual([{ turnId, outcome: expect.objectContaining({ outcome: 'handled' }) as unknown }]);
  expect(answered(phone)).toEqual([REPLY]);
});
