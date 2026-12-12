ALTER TABLE "landlord_charges" ADD COLUMN "home_pence" integer[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "landlord_plan_homes" ADD COLUMN "joined_pence" integer DEFAULT 3000 NOT NULL;--> statement-breakpoint
ALTER TABLE "landlord_plan_homes" ADD COLUMN "joined_room_fee_pence" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "landlord_plan_homes" ADD CONSTRAINT "landlord_plan_homes_joined_check" CHECK ("landlord_plan_homes"."joined_pence" > 0 and "landlord_plan_homes"."joined_room_fee_pence" >= 0);--> statement-breakpoint
-- Homes already on a plan joined at £30 with no room fee; every later insert must say its own price.
ALTER TABLE "landlord_plan_homes" ALTER COLUMN "joined_pence" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "landlord_plan_homes" ALTER COLUMN "joined_room_fee_pence" DROP DEFAULT;--> statement-breakpoint
-- Months raised before this column have no per-home prices; every later insert must give them.
ALTER TABLE "landlord_charges" ALTER COLUMN "home_pence" DROP DEFAULT;
