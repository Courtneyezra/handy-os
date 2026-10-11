ALTER TABLE "job_completions" ADD COLUMN "customer_signed_by" text;--> statement-breakpoint
ALTER TABLE "job_completions" ADD COLUMN "customer_signed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_completions" ADD COLUMN "validation_status" text DEFAULT 'awaiting_customer' NOT NULL;--> statement-breakpoint
ALTER TABLE "job_completions" ADD COLUMN "validation_failures" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "job_completions" ADD CONSTRAINT "job_completions_customer_signed_by_check" CHECK ("job_completions"."customer_signed_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$');--> statement-breakpoint
ALTER TABLE "job_completions" ADD CONSTRAINT "job_completions_validation_status_check" CHECK ("job_completions"."validation_status" in ('awaiting_customer', 'passed', 'failed'));--> statement-breakpoint
ALTER TABLE "job_completions" ADD CONSTRAINT "job_completions_customer_signed_check" CHECK (("job_completions"."customer_signed_by" is null) = ("job_completions"."customer_signed_at" is null));--> statement-breakpoint
ALTER TABLE "job_completions" ADD CONSTRAINT "job_completions_validation_signed_check" CHECK ("job_completions"."validation_status" <> 'passed' or "job_completions"."customer_signed_at" is not null);