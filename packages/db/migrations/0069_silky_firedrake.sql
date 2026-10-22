CREATE TABLE "material_imports" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"supplier" text NOT NULL,
	"source" text NOT NULL,
	"outcome" text NOT NULL,
	"added" integer DEFAULT 0 NOT NULL,
	"priced" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	"started_by" text NOT NULL,
	CONSTRAINT "material_imports_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "material_imports_supplier_check" CHECK ("material_imports"."supplier" in ('screwfix', 'travis_perkins', 'jewson', 'selco')),
	CONSTRAINT "material_imports_source_check" CHECK ("material_imports"."source" in ('apify', 'csv')),
	CONSTRAINT "material_imports_outcome_check" CHECK ("material_imports"."outcome" in ('completed', 'failed')),
	CONSTRAINT "material_imports_started_by_check" CHECK ("material_imports"."started_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "material_imports_counts_check" CHECK ("material_imports"."added" >= 0 and "material_imports"."priced" >= 0 and "material_imports"."skipped" >= 0 and "material_imports"."finished_at" >= "material_imports"."started_at")
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "skus" ADD COLUMN "material_group" text;--> statement-breakpoint
ALTER TABLE "skus" ADD COLUMN "supplier_category" text;--> statement-breakpoint
ALTER TABLE "skus" ADD COLUMN "brand" text;--> statement-breakpoint
ALTER TABLE "skus" ADD COLUMN "supplier_url" text;--> statement-breakpoint
ALTER TABLE "skus" ADD COLUMN "price_inc_vat_pence" integer;--> statement-breakpoint
ALTER TABLE "skus" ADD COLUMN "price_captured_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "material_imports" ADD CONSTRAINT "material_imports_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "material_imports_supplier_idx" ON "material_imports" USING btree ("business_id","supplier","finished_at");--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "skus_supplier_item_key" UNIQUE("business_id","supplier","supplier_item_number");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config', 'masked_sessions', 'material_imports'));--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "skus_material_group_check" CHECK ("skus"."material_group" in ('timber', 'sheet', 'plasterboard', 'aggregates', 'bulk_paint', 'fixings', 'fittings', 'sealants', 'small_electrical', 'small_plumbing', 'decorating', 'tiling', 'consumables'));--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "skus_import_check" CHECK ("skus"."price_captured_at" is null or ("skus"."kind" = 'material' and "skus"."supplier" is not null and "skus"."supplier_item_number" is not null and "skus"."material_group" is not null));--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "skus_inc_vat_check" CHECK ("skus"."price_inc_vat_pence" is null or "skus"."price_inc_vat_pence" >= 0);