ALTER TABLE "offers" DROP CONSTRAINT "offers_response_check";--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "awaiting_days" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_awaiting_days_check" CHECK (case when "offers"."awaiting_days" then ("offers"."response" is null or "offers"."response" = 'lapsed') else "offers"."response" is distinct from 'lapsed' end);--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_response_check" CHECK ("offers"."response" in ('accepted', 'declined', 'timed_out', 'lapsed'));