-- The guards for the money tables, and THE ONE LEDGER held by the database.
--
-- The ledger is append-only like the event record: an entry and its postings are written once, in one
-- transaction, and a mistake is corrected by a new entry that reverses it. The database refuses to
-- commit an entry whose debits and credits differ, whatever code wrote it.

-- Fires at commit for every new entry and every new posting: the entry must have at least two
-- postings, its debits must equal its credits, and a posting must arrive with its entry.
CREATE OR REPLACE FUNCTION handy_ledger_entry_balanced() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  entry uuid;
  debits bigint;
  credits bigint;
  legs integer;
BEGIN
  IF TG_TABLE_NAME = 'ledger_entries' THEN
    entry := NEW.id;
  ELSE
    entry := NEW.entry_id;
    IF NOT EXISTS (
      SELECT 1 FROM public.ledger_entries e
      WHERE e.business_id = NEW.business_id AND e.id = entry AND e.txid = txid_current()
    ) THEN
      RAISE EXCEPTION 'posting % was not written with its ledger entry %: an entry and its postings are one transaction', NEW.id, entry
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  SELECT coalesce(sum(p.amount_pence) FILTER (WHERE p.direction = 'debit'), 0),
         coalesce(sum(p.amount_pence) FILTER (WHERE p.direction = 'credit'), 0),
         count(*)
    INTO debits, credits, legs
    FROM public.ledger_postings p
   WHERE p.business_id = NEW.business_id AND p.entry_id = entry;
  IF legs < 2 OR debits <> credits THEN
    RAISE EXCEPTION 'ledger entry % does not balance: % postings, debits % pence, credits % pence', entry, legs, debits, credits
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint

-- The same guards as migrations/0001_guards.sql, with the ledger made append-only beside the event
-- record. Safe to run again.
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

    -- What the application role may do. Nothing is deleted; the event record and the ledger are not
    -- updated either.
    EXECUTE format('REVOKE ALL ON public.%I FROM handy_app', t.relname);
    IF t.relname IN ('events', 'ledger_entries', 'ledger_postings') THEN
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
