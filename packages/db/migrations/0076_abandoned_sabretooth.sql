CREATE TABLE "knowledge_base_entries" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"key" text NOT NULL,
	"topic" text NOT NULL,
	"question" text NOT NULL,
	"status" text NOT NULL,
	"source" text NOT NULL,
	"fact_check" text DEFAULT 'not_needed' NOT NULL,
	"fact_check_note" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"changed_by" text NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_base_entries_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "knowledge_base_entries_key" UNIQUE("business_id","key"),
	CONSTRAINT "knowledge_base_entries_topic_check" CHECK ("knowledge_base_entries"."topic" in ('insurance', 'coverage', 'guarantee', 'hours', 'lead_time', 'payment', 'deposit_refund', 'pricing', 'booking', 'materials', 'services', 'other')),
	CONSTRAINT "knowledge_base_entries_status_check" CHECK ("knowledge_base_entries"."status" in ('draft', 'approved', 'retired')),
	CONSTRAINT "knowledge_base_entries_fact_check_check" CHECK ("knowledge_base_entries"."fact_check" in ('not_needed', 'needed', 'checked')),
	CONSTRAINT "knowledge_base_entries_checked_check" CHECK (not ("knowledge_base_entries"."status" = 'approved' and "knowledge_base_entries"."fact_check" = 'needed')),
	CONSTRAINT "knowledge_base_entries_key_check" CHECK ("knowledge_base_entries"."key" ~ '^[a-z][a-z0-9_]{1,47}$'),
	CONSTRAINT "knowledge_base_entries_created_by_check" CHECK ("knowledge_base_entries"."created_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "knowledge_base_entries_changed_by_check" CHECK ("knowledge_base_entries"."changed_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$')
);
--> statement-breakpoint
CREATE TABLE "knowledge_base_versions" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"question" text NOT NULL,
	"words" text NOT NULL,
	"status" text NOT NULL,
	"written_by" text NOT NULL,
	"written_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	CONSTRAINT "knowledge_base_versions_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "knowledge_base_versions_version" UNIQUE("business_id","entry_id","version"),
	CONSTRAINT "knowledge_base_versions_status_check" CHECK ("knowledge_base_versions"."status" in ('draft', 'approved', 'superseded')),
	CONSTRAINT "knowledge_base_versions_version_check" CHECK ("knowledge_base_versions"."version" >= 1),
	CONSTRAINT "knowledge_base_versions_written_by_check" CHECK ("knowledge_base_versions"."written_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "knowledge_base_versions_approved_by_check" CHECK ("knowledge_base_versions"."approved_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "knowledge_base_versions_approval_check" CHECK (("knowledge_base_versions"."status" = 'draft') = ("knowledge_base_versions"."approved_by" is null) and ("knowledge_base_versions"."approved_by" is null) = ("knowledge_base_versions"."approved_at" is null))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "knowledge_base_entries" ADD CONSTRAINT "knowledge_base_entries_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_base_versions" ADD CONSTRAINT "knowledge_base_versions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_base_versions" ADD CONSTRAINT "knowledge_base_versions_entry_fk" FOREIGN KEY ("business_id","entry_id") REFERENCES "public"."knowledge_base_entries"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_base_versions_one_draft" ON "knowledge_base_versions" USING btree ("business_id","entry_id") WHERE "knowledge_base_versions"."status" = 'draft';--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_base_versions_one_approved" ON "knowledge_base_versions" USING btree ("business_id","entry_id") WHERE "knowledge_base_versions"."status" = 'approved';--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions'));