ALTER TABLE "job_claims" ADD COLUMN "sold_tier" text;--> statement-breakpoint
ALTER TABLE "job_claims" ADD COLUMN "hold_booking_id" uuid;--> statement-breakpoint
ALTER TABLE "job_claims" ADD CONSTRAINT "job_claims_hold_booking_fk" FOREIGN KEY ("business_id","hold_booking_id") REFERENCES "public"."bookings"("business_id","id") ON DELETE no action ON UPDATE no action;