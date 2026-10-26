-- The guards for a setting's history (`setting_versions`): the same guards as
-- migrations/0007_guard_money.sql, with the history made append-only beside the event record and the
-- ledger. A value a setting once held is written once, by the one settings writer, and never changed,
-- so who set what and when can always be read back. Safe to run again.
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

    -- What the application role may do. Nothing is deleted; the event record, the ledger and a
    -- setting's history are not updated either.
    EXECUTE format('REVOKE ALL ON public.%I FROM handy_app', t.relname);
    IF t.relname IN ('events', 'ledger_entries', 'ledger_postings', 'setting_versions') THEN
      EXECUTE format('GRANT SELECT, INSERT ON public.%I TO handy_app', t.relname);
      EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t.relname || '_append_only', t.relname);
      EXECUTE format(
        'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION handy_forbid_change()',
        t.relname || '_append_only', t.relname
      );
      EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t.relname || '_no_truncate', t.relname);
      EXECUTE format(
        'CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION handy_forbid_change()',
        t.relname || '_no_truncate', t.relname
      );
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

    -- An entry balances, and its postings come with it.
    IF t.relname IN ('ledger_entries', 'ledger_postings') THEN
      EXECUTE format('DROP TRIGGER IF EXISTS ledger_balanced ON public.%I', t.relname);
      EXECUTE format(
        'CREATE CONSTRAINT TRIGGER ledger_balanced AFTER INSERT ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION handy_ledger_entry_balanced()',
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
