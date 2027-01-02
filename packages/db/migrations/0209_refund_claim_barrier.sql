-- The refund claim barrier (docs/deploy.md, "Before the held payment refund release"). A release from
-- before the claim records the refund it is about to ask for as the card's context.refundAttempt and
-- asks the provider only once that has committed; one that finds the attempt already recorded asks
-- again under it without writing. Every recorded attempt moves here to the card's refund_claim column,
-- which only a release that holds the claim reads, and the database refuses any card whose context
-- carries one. Such a release then finds no attempt, has to record one, is refused, and never reaches
-- the provider. The event that records an attempt needs the card's claim on that attempt.
--
-- The move must reach every card, open or closed: a card left carrying the old attempt could be retried
-- under it by an older release, and the guard below would refuse every later write to it, an erasure
-- included. row_security is off for the move, so a role that row-level security binds fails the
-- migration instead of moving nothing; the role that migrates bypasses it.
ALTER TABLE "exceptions" DISABLE TRIGGER require_event;
--> statement-breakpoint
SET LOCAL row_security = off;
--> statement-breakpoint
UPDATE "exceptions"
SET "refund_claim" = "context" -> 'refundAttempt',
    "context" = "context" - 'refundAttempt'
WHERE "context" ? 'refundAttempt';
--> statement-breakpoint
SET LOCAL row_security = on;
--> statement-breakpoint
ALTER TABLE "exceptions" ENABLE TRIGGER require_event;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION handy_refuse_context_refund_attempt() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'exception % carries a refund attempt in its context: a refund attempt is recorded only as the card''s refund claim, by a release that holds it', NEW.id
    USING ERRCODE = 'integrity_constraint_violation';
END
$$;
--> statement-breakpoint
CREATE TRIGGER refund_attempt_needs_claim BEFORE INSERT OR UPDATE ON "exceptions"
FOR EACH ROW WHEN (NEW.context ? 'refundAttempt')
EXECUTE FUNCTION handy_refuse_context_refund_attempt();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION handy_refund_request_needs_claim() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.exceptions x
    WHERE x.business_id = NEW.business_id
      AND x.id = NEW.subject_id
      AND x.refund_claim ->> 'key' = NEW.payload ->> 'attempt'
  ) THEN
    RAISE EXCEPTION 'refund attempt % on exception % has no claim: the card claims an attempt before it is recorded', NEW.payload ->> 'attempt', NEW.subject_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER refund_request_needs_claim BEFORE INSERT ON "events"
FOR EACH ROW WHEN (NEW.type = 'exception.refund_requested')
EXECUTE FUNCTION handy_refund_request_needs_claim();
