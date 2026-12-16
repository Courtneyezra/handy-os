ALTER TABLE "landlords" ADD COLUMN "marketing_consent_identifier_id" uuid;--> statement-breakpoint
ALTER TABLE "landlords" ADD COLUMN "marketing_consent_asked_at" timestamp with time zone;