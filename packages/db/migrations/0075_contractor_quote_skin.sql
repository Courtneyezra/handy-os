ALTER TABLE "contractor_profiles" ADD COLUMN "photo_url" text;--> statement-breakpoint
ALTER TABLE "contractor_profiles" ADD COLUMN "intro" text;--> statement-breakpoint
ALTER TABLE "contractor_profiles" ADD CONSTRAINT "contractor_profiles_photo_check" CHECK ("contractor_profiles"."photo_url" is null or "contractor_profiles"."photo_url" ~ '^https?://');--> statement-breakpoint
ALTER TABLE "contractor_profiles" ADD CONSTRAINT "contractor_profiles_intro_check" CHECK ("contractor_profiles"."intro" is null or char_length("contractor_profiles"."intro") between 1 and 400);