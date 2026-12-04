ALTER TABLE "bookings" DROP CONSTRAINT "bookings_move_reason_check";--> statement-breakpoint
ALTER TABLE "extra_work" ADD COLUMN "visit_days" date[];--> statement-breakpoint
ALTER TABLE "extra_work" ADD COLUMN "visit_slot" text;--> statement-breakpoint
ALTER TABLE "extra_work" ADD COLUMN "visit_minutes" integer;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_move_reason_check" CHECK ("bookings"."move_reason" in ('desk', 'handyman_notice', 'running_late'));--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_visit_slot_check" CHECK ("extra_work"."visit_slot" in ('am', 'pm', 'full_day'));--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_visit_check" CHECK (("extra_work"."visit_days" is null) = ("extra_work"."visit_slot" is null) and ("extra_work"."visit_days" is null) = ("extra_work"."visit_minutes" is null) and ("extra_work"."visit_days" is null or ("extra_work"."status" = 'accepted' and cardinality("extra_work"."visit_days") >= 1 and "extra_work"."visit_minutes" > 0)));