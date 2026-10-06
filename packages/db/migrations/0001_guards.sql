-- The guards under the application code: business separation, the append-only event record, and
-- "no state change without an event". Written by hand; drizzle-kit generates only the tables.
--
-- A later migration that adds a table ends with `SELECT handy_apply_guards();` so the new table is
-- guarded too. packages/db/src/guards.test.ts fails if any table is left unguarded.

-- The role every request runs as. It owns nothing, so row-level security always applies to it.
-- withBusiness() switches to it for each transaction, so the role the application connects as must
-- be a member of it (GRANT handy_app TO <login role>), which is set up with the database itself.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handy_app') THEN
    CREATE ROLE handy_app NOLOGIN;
  END IF;
END
$$;
--> statement-breakpoint

-- The business the current transaction is acting for, set by withBusiness(). NULL when unset, so
-- a query with no business sees no rows and can write none: fail closed.
CREATE OR REPLACE FUNCTION handy_current_business() RETURNS uuid
LANGUAGE sql STABLE
AS $$ SELECT nullif(current_setting('app.business_id', true), '')::uuid $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION handy_forbid_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is refused. A change is a new record that supersedes.', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END
$$;
--> statement-breakpoint

-- Fires at commit for every changed row of a domain table: the same transaction must have recorded
-- an event whose subject is that row. This is what makes "one event path" a property of the
-- database rather than a habit of the code.
CREATE OR REPLACE FUNCTION handy_require_event() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  changed jsonb;
  row_id uuid;
  row_business uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    changed := to_jsonb(OLD);
  ELSE
    changed := to_jsonb(NEW);
  END IF;
  row_id := (changed ->> 'id')::uuid;
  -- The businesses table is the one table whose rows are the business.
  row_business := coalesce((changed ->> 'business_id')::uuid, row_id);
  IF NOT EXISTS (
    SELECT 1
    FROM public.events e
    WHERE e.business_id = row_business
      AND e.subject_table = TG_TABLE_NAME
      AND e.subject_id = row_id
      AND e.txid = txid_current()
  ) THEN
    RAISE EXCEPTION 'no event recorded for % of % % in this transaction: every state change is written with its event, through appendEvent', TG_OP, TG_TABLE_NAME, row_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint

-- Applies every guard to every table in the public schema. Safe to run again.
CREATE OR REPLACE FUNCTION handy_apply_guards() RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  t record;
  business_column text;
BEGIN
  FOR t IN
    SELECT c.oid, c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
    ORDER BY c.relname
  LOOP
    IF t.relname = 'businesses' THEN
      business_column := 'id';
    ELSE
      IF NOT EXISTS (
        SELECT 1 FROM pg_attribute a
        WHERE a.attrelid = t.oid AND a.attname = 'business_id' AND a.attnotnull AND NOT a.attisdropped
      ) THEN
        RAISE EXCEPTION 'table % has no business_id NOT NULL column: every row belongs to a business', t.relname;
      END IF;
      business_column := 'business_id';
    END IF;

    -- Business separation: forced, so it binds the table's owner as well.
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.relname);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t.relname);
    EXECUTE format('DROP POLICY IF EXISTS business_isolation ON public.%I', t.relname);
    EXECUTE format(
      'CREATE POLICY business_isolation ON public.%I FOR ALL USING (%I = handy_current_business()) WITH CHECK (%I = handy_current_business())',
      t.relname, business_column, business_column
    );

    -- What the application role may do. Nothing is deleted; the event record is not updated either.
    EXECUTE format('REVOKE ALL ON public.%I FROM handy_app', t.relname);
    IF t.relname = 'events' THEN
      EXECUTE format('GRANT SELECT, INSERT ON public.%I TO handy_app', t.relname);
      EXECUTE 'DROP TRIGGER IF EXISTS events_append_only ON public.events';
      EXECUTE 'CREATE TRIGGER events_append_only BEFORE UPDATE OR DELETE ON public.events FOR EACH ROW EXECUTE FUNCTION handy_forbid_change()';
      EXECUTE 'DROP TRIGGER IF EXISTS events_no_truncate ON public.events';
      EXECUTE 'CREATE TRIGGER events_no_truncate BEFORE TRUNCATE ON public.events FOR EACH STATEMENT EXECUTE FUNCTION handy_forbid_change()';
    ELSE
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO handy_app', t.relname);
    END IF;

    -- Every table is a domain table unless it is the event record or its outbox.
    IF t.relname NOT IN ('events', 'event_outbox') THEN
      EXECUTE format('DROP TRIGGER IF EXISTS require_event ON public.%I', t.relname);
      EXECUTE format(
        'CREATE CONSTRAINT TRIGGER require_event AFTER INSERT OR UPDATE OR DELETE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION handy_require_event()',
        t.relname
      );
    END IF;
  END LOOP;

  GRANT USAGE ON SCHEMA public TO handy_app;
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO handy_app;
END
$$;
--> statement-breakpoint

SELECT handy_apply_guards();
