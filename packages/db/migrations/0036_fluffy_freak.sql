DROP INDEX "bookings_live_job_key";--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "change_of_booking_id" uuid;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_change_fk" FOREIGN KEY ("business_id","change_of_booking_id") REFERENCES "public"."bookings"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bookings_live_change_key" ON "bookings" USING btree ("business_id","change_of_booking_id") WHERE "bookings"."status" = 'held';--> statement-breakpoint
CREATE UNIQUE INDEX "bookings_live_job_key" ON "bookings" USING btree ("business_id","job_id") WHERE "bookings"."status" in ('held', 'confirmed') and "bookings"."change_of_booking_id" is null;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_change_check" CHECK ("bookings"."change_of_booking_id" is null or ("bookings"."change_of_booking_id" <> "bookings"."id" and "bookings"."status" <> 'confirmed'));