CREATE TABLE "estimate_adjustments" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"quote_version_id" uuid NOT NULL,
	"line_key" text NOT NULL,
	"category" text NOT NULL,
	"ai_minutes" integer NOT NULL,
	"minutes" integer NOT NULL,
	"step_minutes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "estimate_adjustments_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "estimate_adjustments_category_check" CHECK ("estimate_adjustments"."category" in ('general_fixing', 'flat_pack', 'tv_mounting', 'carpentry', 'plumbing_minor', 'electrical_minor', 'painting', 'tiling', 'plastering', 'lock_change', 'guttering', 'pressure_washing', 'fencing', 'garden_maintenance', 'bathroom_fitting', 'kitchen_fitting', 'door_fitting', 'flooring', 'curtain_blinds', 'silicone_sealant', 'shelving', 'furniture_repair', 'waste_removal', 'other')),
	CONSTRAINT "estimate_adjustments_minutes_check" CHECK ("estimate_adjustments"."ai_minutes" >= 0 and "estimate_adjustments"."minutes" >= 1 and "estimate_adjustments"."step_minutes" >= 1 and char_length("estimate_adjustments"."line_key") between 1 and 80)
);
--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "documents_kind_check";--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "quote_line_materials" DROP CONSTRAINT "quote_line_materials_cost_check";--> statement-breakpoint
ALTER TABLE "quote_line_materials" ALTER COLUMN "sku_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "quote_line_materials" ADD COLUMN "source" text DEFAULT 'price_list' NOT NULL;--> statement-breakpoint
ALTER TABLE "quote_line_materials" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "quote_line_materials" ADD COLUMN "receipt_document_id" uuid;--> statement-breakpoint
ALTER TABLE "quote_line_materials" ADD COLUMN "needs_check" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "estimate_adjustments" ADD CONSTRAINT "estimate_adjustments_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimate_adjustments" ADD CONSTRAINT "estimate_adjustments_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimate_adjustments" ADD CONSTRAINT "estimate_adjustments_version_fk" FOREIGN KEY ("business_id","quote_version_id") REFERENCES "public"."quote_versions"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_line_materials" ADD CONSTRAINT "quote_line_materials_receipt_fk" FOREIGN KEY ("business_id","receipt_document_id") REFERENCES "public"."documents"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "quote_line_materials_receipt_key" ON "quote_line_materials" USING btree ("business_id","quote_line_id","receipt_document_id") WHERE "quote_line_materials"."receipt_document_id" is not null;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_kind_check" CHECK ("documents"."kind" in ('customer_photo', 'customer_video', 'before', 'after', 'signature', 'invoice_pdf', 'certificate', 'quote_pdf', 'call_recording', 'voice_note_transcript', 'receipt'));--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments'));--> statement-breakpoint
ALTER TABLE "quote_line_materials" ADD CONSTRAINT "quote_line_materials_source_check" CHECK ("quote_line_materials"."source" in ('price_list', 'receipt'));--> statement-breakpoint
ALTER TABLE "quote_line_materials" ADD CONSTRAINT "quote_line_materials_shape_check" CHECK (("quote_line_materials"."source" = 'price_list' and "quote_line_materials"."sku_id" is not null and "quote_line_materials"."receipt_document_id" is null and "quote_line_materials"."needs_check" = false and "quote_line_materials"."name" is null and "quote_line_materials"."unit_cost_pence" >= 0) or ("quote_line_materials"."source" = 'receipt' and "quote_line_materials"."sku_id" is null and "quote_line_materials"."name" is not null and "quote_line_materials"."receipt_document_id" is not null and "quote_line_materials"."needs_check" = true and "quote_line_materials"."unit_cost_pence" > 0));