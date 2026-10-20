import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

it('backfills human-controlled conversations from their latest business-scoped control event', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE conversations (business_id text NOT NULL, id text NOT NULL, control text NOT NULL);
      CREATE TABLE events (business_id text, subject_id text, subject_table text, type text, actor text, seq bigint);
      INSERT INTO conversations VALUES ('first', 'shared-id', 'human'), ('second', 'shared-id', 'human'),
        ('first', 'no-event', 'human'), ('first', 'desk', 'desk');
      INSERT INTO events VALUES
        ('first', 'shared-id', 'conversations', 'conversation.control_changed', 'party:00000000-0000-4000-8000-000000000001', 1),
        ('first', 'shared-id', 'conversations', 'conversation.control_changed', 'party:00000000-0000-4000-8000-000000000002', 2),
        ('second', 'shared-id', 'conversations', 'conversation.control_changed', 'system:legacy_operator', 3);
      CREATE FUNCTION require_event_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'event required'; END; $$;
      CREATE TRIGGER require_event BEFORE UPDATE ON conversations FOR EACH ROW EXECUTE FUNCTION require_event_test();
    `);
    const migration = readFileSync(new URL('../migrations/0059_thread_hold.sql', import.meta.url), 'utf8');
    await db.exec(migration);
    expect(
      (
        await db.query(
          'SELECT business_id, id, human_holds_thread, thread_held_by FROM conversations ORDER BY business_id, id',
        )
      ).rows,
    ).toEqual([
      { business_id: 'first', id: 'desk', human_holds_thread: false, thread_held_by: null },
      {
        business_id: 'first',
        id: 'no-event',
        human_holds_thread: true,
        thread_held_by: 'system:thread_hold_migration',
      },
      {
        business_id: 'first',
        id: 'shared-id',
        human_holds_thread: true,
        thread_held_by: 'party:00000000-0000-4000-8000-000000000002',
      },
      {
        business_id: 'second',
        id: 'shared-id',
        human_holds_thread: true,
        thread_held_by: 'system:legacy_operator',
      },
    ]);
    await expect(db.exec("UPDATE conversations SET control = 'desk' WHERE id = 'no-event'")).rejects.toThrow(
      'event required',
    );
  } finally {
    await db.close();
  }
});
