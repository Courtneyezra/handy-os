ALTER TABLE "landlord_plan_homes" ADD COLUMN "joined_pence" integer DEFAULT 3000 NOT NULL;--> statement-breakpoint
ALTER TABLE "landlord_plan_homes" ADD COLUMN "joined_room_fee_pence" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "landlord_charges" ADD COLUMN "home_pence" integer[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "landlord_plan_homes" ADD CONSTRAINT "landlord_plan_homes_joined_check" CHECK ("landlord_plan_homes"."joined_pence" > 0 and "landlord_plan_homes"."joined_room_fee_pence" >= 0);--> statement-breakpoint
ALTER TABLE "landlord_plan_homes" ALTER COLUMN "joined_pence" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "landlord_plan_homes" ALTER COLUMN "joined_room_fee_pence" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "landlord_charges" ALTER COLUMN "home_pence" DROP DEFAULT;
