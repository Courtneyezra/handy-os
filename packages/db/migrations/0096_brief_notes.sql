CREATE TABLE "brief_notes" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"day" date NOT NULL,
	"sentences" jsonb NOT NULL,
	"figures" jsonb NOT NULL,
	"model" text NOT NULL,
	"written_at" timestamp with time zone NOT NULL,
	CONSTRAINT "brief_notes_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "brief_notes_day_key" UNIQUE("business_id","day"),
	CONSTRAINT "brief_notes_sentences_check" CHECK (jsonb_typeof("brief_notes"."sentences") = 'array' and jsonb_array_length("brief_notes"."sentences") = 3)
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "brief_notes" ADD CONSTRAINT "brief_notes_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config', 'masked_sessions', 'material_imports', 'brief_notes', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals'));