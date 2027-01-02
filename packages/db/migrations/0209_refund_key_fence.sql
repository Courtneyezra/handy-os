-- The refund attempt key fence (docs/deploy.md, "Before the held payment refund release"). A card's
-- refund attempt key counts its exception.refund_failed events whose reason is not refund_pending
-- (`refundAttemptKey`, packages/desk). This release never writes one: a refund the provider did not make
-- stays under the key it was asked under. A release from before it writes one after a refusal, and its
-- next press then asks under a new key while a part under the old one may still be made. The database
-- refuses that write, so during the overlap, and after a rollback while the fence stands, an older
-- release's refusal fails its press and moves no key. Events written before the fence keep counting.
-- The migrations are forward-only: the runbook says when and how to drop the fence after a rollback.
CREATE OR REPLACE FUNCTION handy_refuse_refund_key_advance() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.payload ->> 'reason' <> 'refund_pending' THEN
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
