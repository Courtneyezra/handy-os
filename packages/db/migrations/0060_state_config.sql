CREATE TABLE "state_config" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"state" text NOT NULL,
	"version" integer NOT NULL,
	"instructions" text NOT NULL,
	"tools" jsonb NOT NULL,
	"tool_budget" integer NOT NULL,
	"question_budget" integer NOT NULL,
	"nudges" jsonb NOT NULL,
	"changed_by" text NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "state_config_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "state_config_state" UNIQUE("business_id","state"),
	CONSTRAINT "state_config_state_check" CHECK ("state_config"."state" in ('chat_scoping', 'ready', 'quoted', 'booked', 'post_job', 'not_serviceable')),
	CONSTRAINT "state_config_version_check" CHECK ("state_config"."version" >= 1),
	CONSTRAINT "state_config_tool_budget_check" CHECK ("state_config"."tool_budget" between 1 and 20),
	CONSTRAINT "state_config_question_budget_check" CHECK ("state_config"."question_budget" between 0 and 20),
	CONSTRAINT "state_config_changed_by_check" CHECK ("state_config"."changed_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$')
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "state_config" ADD CONSTRAINT "state_config_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config'));