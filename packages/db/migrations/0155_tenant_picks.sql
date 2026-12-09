ALTER TABLE "bookings" DROP CONSTRAINT "bookings_move_reason_check";--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "tenant_pick_token" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "tenant_picks_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_tenant_pick_token_key" ON "jobs" USING btree ("business_id","tenant_pick_token");--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_move_reason_check" CHECK ("bookings"."move_reason" in ('desk', 'handyman_notice', 'running_late', 'tenant_picks'));