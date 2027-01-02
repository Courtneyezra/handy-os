/**
 * Intent: HAO-2147's engineering call on HAO-2134: the treg call record is added after every migration already on main
 * (the job parts migrations are the latest), and a database already on main's migrations (with events written)
 * upgrades to the new table, its guards and the event subject, keeping what it held and main's voice columns.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from './testing';

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase({ before: '0208_treg_calls' });
}, 180_000);
afterAll(() => t.close());

it('upgrades a database already on the migrations on main, keeping its events and the voice columns, to the treg call table with its guards and event subject', async () => {
  const business = '00000000-0000-4000-8000-0000000000a1';
  // One statement, so the business and its event commit together, as the guard requires.
  await t.admin(
    `with b as (
       insert into businesses (id, slug, trading_name, is_test) values ($1, 'treg-migration', 'Invented Migration Business', true)
     )
     insert into events (business_id, type, schema_version, actor, subject_table, subject_id, payload, idempotency_key)
     values ($1, 'business.created', 1, 'system:test', 'businesses', $1, '{}', 'treg-migration-fixture')`,
    [business],
  );
  expect(await t.admin(`select to_regclass('public.treg_calls')::text as name`)).toEqual([{ name: null }]);
  const voice = () =>
    t.admin(
      `select column_name from information_schema.columns where table_name = 'extra_work' and column_name like 'voice_%' order by 1`,
    );
  expect(await voice()).toEqual([{ column_name: 'voice_id' }, { column_name: 'voice_seconds' }]);

  await t.migrate();

  expect(await t.admin(`select to_regclass('public.treg_calls')::text as name`)).toEqual([
    { name: 'treg_calls' },
  ]);
  expect(await voice()).toEqual([{ column_name: 'voice_id' }, { column_name: 'voice_seconds' }]);
  expect(
    await t.admin(`select idempotency_key from events where business_id = $1 and type = 'business.created'`, [
      business,
    ]),
  ).toEqual([{ idempotency_key: 'treg-migration-fixture' }]);
  expect(
    (
      await t.admin<{ indexdef: string }>(
        `select indexdef from pg_indexes where tablename = 'treg_calls' and indexname = 'treg_calls_key_open'`,
      )
    )[0]?.indexdef,
  ).toMatch(/UNIQUE.*WHERE.*reserved.*held/);
  // The guard migration ran: the table is row-secured, and the event record now names it as a subject.
  expect(
    await t.admin(`select relrowsecurity, relforcerowsecurity from pg_class where relname = 'treg_calls'`),
  ).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
  await t.admin(
    `insert into events (business_id, type, schema_version, actor, subject_table, subject_id, payload, idempotency_key)
     values ($1, 'treg.call', 1, 'system:test', 'treg_calls', $1, '{}', 'treg-migration-subject')`,
    [business],
  );
}, 120_000);
