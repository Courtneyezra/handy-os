/**
 * The database's own guarantees, read from its catalogue after every migration has run: a business
 * on every row, no reference across businesses, row-level security forced on every table, and the
 * event guards in place. A table that lands without them fails here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DOMAIN_TABLES } from '@handy-os/contracts';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import * as schema from './schema';
import { createTestDatabase, MIGRATIONS_FOLDER, type TestDatabase } from './testing';

/** The tables that are the event path's own plumbing rather than state. */
const EVENT_PATH_TABLES = ['event_outbox', 'events'];
/** The records that are written once and never changed: the event record and the ledger. */
const APPEND_ONLY_TABLES = ['events', 'ledger_entries', 'ledger_postings', 'setting_versions'];

let t: TestDatabase;
let tables: string[];
beforeAll(async () => {
  t = await createTestDatabase();
  tables = (
    await t.admin<{ tablename: string }>(
      `select tablename from pg_tables where schemaname = 'public' order by 1`,
    )
  ).map((r) => r.tablename);
});
afterAll(() => t.close());

describe('every table', () => {
  it('is in the Drizzle schema, and the schema has no table the database lacks', () => {
    const declared = Object.values(schema).map((table) => getTableConfig(table as PgTable).name);
    expect([...declared].sort()).toEqual(tables);
  });

  it('carries business_id NOT NULL and leads its primary key with it', async () => {
    for (const table of tables.filter((n) => n !== 'businesses')) {
      const [column] = await t.admin<{ is_nullable: string; data_type: string }>(
        `select is_nullable, data_type from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = 'business_id'`,
        [table],
      );
      expect(column, `${table} has no business_id`).toEqual({ is_nullable: 'NO', data_type: 'uuid' });
      const pk = await t.admin<{ attname: string }>(
        `select a.attname from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
         where i.indrelid = ('public.' || $1)::regclass and i.indisprimary order by array_position(i.indkey, a.attnum)`,
        [table],
      );
      expect(
        pk.map((r) => r.attname),
        `${table} primary key`,
      ).toEqual(['business_id', 'id']);
    }
  });

  it('references another table only within the same business', async () => {
    const fks = await t.admin<{
      name: string;
      source: string;
      target: string;
      columns: string[];
      target_columns: string[];
    }>(
      `select c.conname as name, c.conrelid::regclass::text as source, c.confrelid::regclass::text as target,
              (select array_agg(a.attname::text order by k.ord) from unnest(c.conkey) with ordinality k(attnum, ord)
                 join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum) as columns,
              (select array_agg(a.attname::text order by k.ord) from unnest(c.confkey) with ordinality k(attnum, ord)
                 join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.attnum) as target_columns
       from pg_constraint c where c.contype = 'f' and c.connamespace = 'public'::regnamespace`,
    );
    expect(fks.length).toBeGreaterThan(30);
    for (const fk of fks) {
      if (fk.target === 'businesses') {
        expect(fk.columns, fk.name).toEqual(['business_id']);
        continue;
      }
      expect(fk.columns[0], `${fk.name} does not start with business_id`).toBe('business_id');
      expect(fk.target_columns, `${fk.name} does not land on (business_id, id)`).toEqual([
        'business_id',
        'id',
      ]);
    }
  });

  it('has row-level security enabled and forced, with the business policy', async () => {
    const rows = await t.admin<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
      policies: string[] | null;
    }>(
      `select c.relname, c.relrowsecurity, c.relforcerowsecurity,
              (select array_agg(p.polname::text) from pg_policy p where p.polrelid = c.oid) as policies
       from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' order by 1`,
    );
    expect(rows.map((r) => r.relname)).toEqual(tables);
    for (const r of rows) {
      expect(r, r.relname).toMatchObject({
        relrowsecurity: true,
        relforcerowsecurity: true,
        policies: ['business_isolation'],
      });
    }
  });

  it('lets the application role read, insert and update, never delete; and only read and insert the event record and the ledger', async () => {
    for (const table of tables) {
      const [p] = await t.admin<{ s: boolean; i: boolean; u: boolean; d: boolean; tr: boolean }>(
        `select has_table_privilege('handy_app', $1, 'select') s, has_table_privilege('handy_app', $1, 'insert') i,
                has_table_privilege('handy_app', $1, 'update') u, has_table_privilege('handy_app', $1, 'delete') d,
                has_table_privilege('handy_app', $1, 'truncate') tr`,
        [`public.${table}`],
      );
      expect(p, table).toEqual({
        s: true,
        i: true,
        u: !APPEND_ONLY_TABLES.includes(table),
        d: false,
        tr: false,
      });
    }
  });

  it('refuses any change to an append-only record, whoever asks', async () => {
    const guarded = await t.admin<{ relname: string; tgname: string }>(
      `select c.relname, g.tgname from pg_trigger g join pg_class c on c.oid = g.tgrelid
       where g.tgname ~ '_(append_only|no_truncate)$' order by 1, 2`,
    );
    expect(guarded.map((r) => `${r.relname}:${r.tgname}`)).toEqual(
      APPEND_ONLY_TABLES.flatMap((table) => [
        `${table}:${table}_append_only`,
        `${table}:${table}_no_truncate`,
      ]),
    );
  });
});

describe('the event guards', () => {
  it('every table but the event path’s own is a domain table, in the vocabulary and guarded by the commit check', async () => {
    const domain = tables.filter((n) => !EVENT_PATH_TABLES.includes(n));
    expect(domain).toEqual([...DOMAIN_TABLES].sort());
    const guarded = await t.admin<{ relname: string }>(
      `select c.relname from pg_trigger g join pg_class c on c.oid = g.tgrelid
       where g.tgname = 'require_event' and g.tgdeferrable and g.tginitdeferred order by 1`,
    );
    expect(guarded.map((r) => r.relname)).toEqual(domain);
  });

  it('applying the guards again changes nothing, and a table with no business is refused', async () => {
    await t.admin(`select handy_apply_guards()`);
    const policies = await t.admin(
      `select 1 from pg_policy p join pg_class c on c.oid = p.polrelid where c.relnamespace = 'public'::regnamespace`,
    );
    expect(policies).toHaveLength(tables.length);
    await t.admin(`create table public.stray (id uuid primary key)`);
    await expect(t.admin(`select handy_apply_guards()`)).rejects.toThrow(
      /stray has no business_id NOT NULL column/,
    );
    await t.admin(`drop table public.stray`);
  });

  it('running the migrations again is a no-op: the journal remembers what was applied', async () => {
    const journal = JSON.parse(
      fs.readFileSync(path.join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
    ) as { entries: unknown[] };
    const before = await t.admin(`select hash from drizzle.__drizzle_migrations order by id`);
    expect(before).toHaveLength(journal.entries.length);
    await t.migrate();
    expect(await t.admin(`select hash from drizzle.__drizzle_migrations order by id`)).toEqual(before);
  });
});
