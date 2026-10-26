ALTER TABLE "masked_sessions" DROP CONSTRAINT "masked_sessions_closed_reason_check";--> statement-breakpoint
DROP INDEX "masked_sessions_open_customer_key";--> statement-breakpoint
DROP INDEX "masked_sessions_open_contractor_key";--> statement-breakpoint
ALTER TABLE "contractor_profiles" ADD COLUMN "masked_number" text;--> statement-breakpoint
CREATE INDEX "masked_sessions_open_number_idx" ON "masked_sessions" USING btree ("business_id","pool_number","customer_party_id") WHERE "masked_sessions"."state" = 'open';--> statement-breakpoint
ALTER TABLE "contractor_profiles" ADD CONSTRAINT "contractor_profiles_masked_number_key" UNIQUE("business_id","masked_number");--> statement-breakpoint
ALTER TABLE "contractor_profiles" ADD CONSTRAINT "contractor_profiles_masked_number_check" CHECK ("contractor_profiles"."masked_number" is null or "contractor_profiles"."masked_number" ~ '^\+[1-9][0-9]{7,14}$');--> statement-breakpoint
ALTER TABLE "masked_sessions" ADD CONSTRAINT "masked_sessions_closed_reason_check" CHECK ("masked_sessions"."closed_reason" in ('released', 'expired', 'replaced', 'number_withdrawn'));