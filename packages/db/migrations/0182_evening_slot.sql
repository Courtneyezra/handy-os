ALTER TABLE "bookings" DROP CONSTRAINT "bookings_slot_check";--> statement-breakpoint
ALTER TABLE "extra_work" DROP CONSTRAINT "extra_work_visit_slot_check";--> statement-breakpoint
ALTER TABLE "gap_offers" DROP CONSTRAINT "gap_offers_slot_check";--> statement-breakpoint
ALTER TABLE "job_claims" DROP CONSTRAINT "job_claims_slot_check";--> statement-breakpoint
ALTER TABLE "job_offers" DROP CONSTRAINT "job_offers_slot_check";--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_slot_check" CHECK ("bookings"."slot" in ('am', 'pm', 'full_day', 'evening'));--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_visit_slot_check" CHECK ("extra_work"."visit_slot" in ('am', 'pm', 'full_day', 'evening'));--> statement-breakpoint
ALTER TABLE "gap_offers" ADD CONSTRAINT "gap_offers_slot_check" CHECK ("gap_offers"."slot" in ('am', 'pm', 'full_day', 'evening'));--> statement-breakpoint
ALTER TABLE "job_claims" ADD CONSTRAINT "job_claims_slot_check" CHECK ("job_claims"."slot" in ('am', 'pm', 'full_day', 'evening'));--> statement-breakpoint
ALTER TABLE "job_offers" ADD CONSTRAINT "job_offers_slot_check" CHECK ("job_offers"."slot" in ('am', 'pm', 'full_day', 'evening'));