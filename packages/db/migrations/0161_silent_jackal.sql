ALTER TABLE "landlords" ADD COLUMN "confirm_code" text;--> statement-breakpoint
ALTER TABLE "landlords" ADD COLUMN "confirm_hash" text;--> statement-breakpoint
ALTER TABLE "landlords" ADD COLUMN "confirm_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "landlords" ADD COLUMN "browser_hash" text;--> statement-breakpoint
ALTER TABLE "landlords" ADD COLUMN "browser_link_hash" text;--> statement-breakpoint
ALTER TABLE "landlords" ADD CONSTRAINT "landlords_confirm_key" UNIQUE("business_id","confirm_hash");--> statement-breakpoint
ALTER TABLE "landlords" ADD CONSTRAINT "landlords_browser_key" UNIQUE("business_id","browser_hash");--> statement-breakpoint
ALTER TABLE "landlords" ADD CONSTRAINT "landlords_confirm_check" CHECK (("landlords"."confirm_code" is null) = ("landlords"."confirm_hash" is null) and ("landlords"."confirm_hash" is null) = ("landlords"."confirm_expires_at" is null));--> statement-breakpoint
ALTER TABLE "landlords" ADD CONSTRAINT "landlords_browser_check" CHECK (("landlords"."browser_hash" is null) = ("landlords"."browser_link_hash" is null));