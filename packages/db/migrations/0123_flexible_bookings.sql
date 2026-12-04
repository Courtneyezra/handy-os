ALTER TABLE "job_claims" ADD COLUMN "flex_through" date;--> statement-breakpoint
ALTER TABLE "job_claims" ADD COLUMN "excluded_days" jsonb;--> statement-breakpoint
ALTER TABLE "job_claims" ADD COLUMN "picked_at" timestamp with time zone;