-- The refund guards of the held payment refund release (docs/deploy.md, "Before the held payment refund
-- release"). The effect_intents triggers come first: the effect path takes effect_intents before events,
-- so a migration taking them in that order never waits on a transaction that waits on it.
--
-- Refunds pause during an update. A desk refund is claimed under its effect key (`refund:refund:<card>:<n>`)
-- before the provider is asked; while this trigger is enabled, a claim that commits still `submitting`, the
-- one that sends, is refused at commit. A claim settled in the same transaction records what the provider
-- already did (its webhook, a lookup) and goes through, so a refund asked before the pause still finishes
-- and is recorded. An older build cannot tell it is paused, so the trigger, not its code, stops its sends.
CREATE OR REPLACE FUNCTION handy_refuse_paused_refund_claim() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM effect_intents
    WHERE business_id = NEW.business_id AND id = NEW.id AND state = 'submitting'
  ) THEN
    RAISE EXCEPTION 'refunds are paused for an update: nothing is asked of the payment provider under %', NEW.effect_key
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER effect_intents_refund_pause AFTER UPDATE ON "effect_intents"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (OLD.state = 'intent' AND NEW.state = 'submitting' AND NEW.effect_key LIKE 'refund:refund:%')
EXECUTE FUNCTION handy_refuse_paused_refund_claim();
--> statement-breakpoint
-- A card's attempt key moves on with each counted refund failure: an older build wrote one after a
-- refusal, and this release writes one only past a refund settled as made in part (the fence below). Under
-- a key moved past one already asked, a part under the earlier key may have been made, so a send under it
-- could give back more than was approved: this release reads the earlier keys at the provider first
-- (`refundOnce`'s `pastKeys`) and says so for its claim's transaction (`handy.refund_earlier_keys_read`).
-- A claim without it, an older build's, is refused at commit whether refunds are paused or not. Neither
-- trigger is ever dropped: an older build rolled back to still never sends under such a key.
CREATE OR REPLACE FUNCTION handy_refuse_refund_claim_past_an_asked_key() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  attempt text[] := regexp_match(NEW.effect_key, '^refund:refund:(.+):([0-9]+)$');
BEGIN
  IF attempt IS NULL OR attempt[2]::int = 0
     OR current_setting('handy.refund_earlier_keys_read', true) IS NOT DISTINCT FROM 'on' THEN
    RETURN NULL;
  END IF;
  IF EXISTS (
    SELECT 1 FROM effect_intents
    WHERE business_id = NEW.business_id AND id = NEW.id AND state = 'submitting'
  ) AND EXISTS (
    SELECT 1 FROM effect_intents
    WHERE business_id = NEW.business_id
      AND effect_key IN (
        SELECT 'refund:refund:' || attempt[1] || ':' || earlier
        FROM generate_series(0, attempt[2]::int - 1) AS earlier
      )
  ) THEN
    RAISE EXCEPTION 'refund % is under a key moved past one already asked of the payment provider: only a release that reads the earlier keys sends it', NEW.effect_key
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER effect_intents_refund_earlier_keys AFTER UPDATE ON "effect_intents"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (OLD.state = 'intent' AND NEW.state = 'submitting' AND NEW.effect_key LIKE 'refund:refund:%')
EXECUTE FUNCTION handy_refuse_refund_claim_past_an_asked_key();
--> statement-breakpoint
-- Whether refunds are paused, which this release reads before a press writes anything.
CREATE OR REPLACE FUNCTION handy_refunds_paused() RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.effect_intents'::regclass
      AND tgname = 'effect_intents_refund_pause'
      AND tgenabled <> 'D'
  );
$$;
--> statement-breakpoint
-- Pausing and resuming alter the table, so only the role that owns it, the one that migrates, can.
CREATE OR REPLACE FUNCTION handy_pause_refunds() RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  ALTER TABLE effect_intents ENABLE TRIGGER effect_intents_refund_pause;
END;
$$;
--> statement-breakpoint
-- Refunds resume only once every refund already started is accounted for: no claim is still out, and none
-- was claimed within ten minutes, twice the bound on a provider call (`EFFECT_STALE_MS`), so no sender can
-- still be asking, whatever the skew between a server's clock and the database's. row_security is off so
-- that a role row-level security binds fails here instead of reading no rows.
CREATE OR REPLACE FUNCTION handy_resume_refunds() RETURNS void
LANGUAGE plpgsql
SET row_security = off
AS $$
DECLARE
  live text;
BEGIN
  SELECT string_agg(effect_key, ', ' ORDER BY effect_key) INTO live
  FROM (
    SELECT effect_key FROM effect_intents
    WHERE effect_key LIKE 'refund:refund:%'
      AND (state = 'submitting' OR (state <> 'intent' AND updated_at > now() - interval '10 minutes'))
    ORDER BY effect_key
    LIMIT 20
  ) still;
  IF live IS NOT NULL THEN
    RAISE EXCEPTION 'refunds stay paused: a sender may still be asking the payment provider under %', live
      USING ERRCODE = 'object_in_use';
  END IF;
  ALTER TABLE effect_intents DISABLE TRIGGER effect_intents_refund_pause;
END;
$$;
--> statement-breakpoint
-- A database that holds no business yet has no refund and no older build to keep from sending: it starts
-- with refunds running. One that holds a business starts paused, before this release's code serves.
-- row_security is off for the read alone, so a role it binds fails instead of reading no business.
DO $$
DECLARE
  was text := current_setting('row_security');
BEGIN
  PERFORM set_config('row_security', 'off', true);
  IF NOT EXISTS (SELECT 1 FROM businesses) THEN
    ALTER TABLE effect_intents DISABLE TRIGGER effect_intents_refund_pause;
  END IF;
  PERFORM set_config('row_security', was, true);
END;
$$;
--> statement-breakpoint
-- The refund attempt key fence. A card's refund attempt key counts its exception.refund_failed events whose
-- reason is not refund_pending (`refundAttemptKey`, packages/desk). A release from before this one writes
-- one after a refusal, and its next press then asks under a new key while a part under the old one may
-- still be made: the database refuses that write, so an older build's refusal fails its press and moves no
-- key. Its hold while an earlier refund on the job is out goes through, as it wrote it: nothing was asked
-- under the key it leaves, and that build answers its press as a hold. So does refund_partial while the
-- refund under the card's current key is settled as made in part (`settlePartialRefund`, packages/money),
-- whichever build writes it: every part of that refund is final and the part that went back is posted in
-- the same transaction, so the rest is asked under a new key. Events written before the fence keep
-- counting. The migrations are forward-only and the fence stays after a rollback.
CREATE OR REPLACE FUNCTION handy_refuse_refund_key_advance() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.payload ->> 'reason' = 'refund_partial' AND EXISTS (
    SELECT 1 FROM effect_intents
    WHERE business_id = NEW.business_id
      AND state = 'failed'
      AND local_receipt LIKE 'partial:%'
      AND effect_key = 'refund:refund:' || NEW.subject_id || ':' || (
        SELECT count(*) FROM events
        WHERE business_id = NEW.business_id
          AND subject_id = NEW.subject_id
          AND type = 'exception.refund_failed'
          AND payload ->> 'reason' <> 'refund_pending'
      )
  ) THEN
    RETURN NEW;
  END IF;
  IF NEW.payload ->> 'reason' NOT IN ('refund_pending', 'earlier_refund_outstanding') THEN
    RAISE EXCEPTION 'a refund failure on exception % would move it to a new refund attempt key: this release keeps a refund the provider did not make under the key it was asked under', NEW.subject_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER events_refund_key_fence BEFORE INSERT ON "events" FOR EACH ROW
WHEN (NEW.type = 'exception.refund_failed')
EXECUTE FUNCTION handy_refuse_refund_key_advance();
