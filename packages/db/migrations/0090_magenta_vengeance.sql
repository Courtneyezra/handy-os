ALTER TABLE "bookings" ADD COLUMN "move_kind" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "move_reason" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "move_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "move_requested_by" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_move_kind_check" CHECK ("bookings"."move_kind" in ('handyman', 'day'));--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_move_reason_check" CHECK ("bookings"."move_reason" in ('desk', 'handyman_notice'));--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_move_requested_by_check" CHECK ("bookings"."move_requested_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$');--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_move_check" CHECK (("bookings"."move_kind" is null) = ("bookings"."move_reason" is null) and ("bookings"."move_kind" is null) = ("bookings"."move_requested_at" is null) and ("bookings"."move_kind" is null) = ("bookings"."move_requested_by" is null) and ("bookings"."move_kind" is null or "bookings"."status" = 'confirmed'));