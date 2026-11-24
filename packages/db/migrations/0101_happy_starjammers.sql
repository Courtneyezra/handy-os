ALTER TABLE "quote_versions" DROP CONSTRAINT "quote_versions_status_check";--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "instant_judged" boolean;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "instant_reason" text;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "instant_note" text;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "instant_scope_version" integer;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "instant_override" boolean;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "instant_override_by" text;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "instant_override_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "instant_override_scope_version" integer;--> statement-breakpoint
CREATE UNIQUE INDEX "quote_versions_proposed_key" ON "quote_versions" USING btree ("business_id","quote_id","priced_for") WHERE "quote_versions"."status" = 'proposed';--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_proposed_check" CHECK ("quote_versions"."status" <> 'proposed' or ("quote_versions"."priced_for" is not null and "quote_versions"."approved_by" is not null and "quote_versions"."pricing" ? 'ownPrice'));--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_status_check" CHECK ("quote_versions"."status" in ('draft', 'offered', 'approved', 'proposed', 'held', 'declined', 'superseded'));--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_instant_reason_check" CHECK ("quotes"."instant_reason" in ('confident_scope', 'model_unsure', 'open_questions', 'line_unsure'));--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_instant_judged_check" CHECK (("quotes"."instant_judged" is null) = ("quotes"."instant_reason" is null) and ("quotes"."instant_judged" is null) = ("quotes"."instant_scope_version" is null));--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_instant_override_check" CHECK (("quotes"."instant_override" is null) = ("quotes"."instant_override_by" is null) and ("quotes"."instant_override" is null) = ("quotes"."instant_override_at" is null) and ("quotes"."instant_override" is null) = ("quotes"."instant_override_scope_version" is null));--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_instant_override_by_check" CHECK ("quotes"."instant_override_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$');