CREATE TABLE "contractor_rate_cards" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"hourly_pence" integer NOT NULL,
	"minimum_charge_pence" integer DEFAULT 0 NOT NULL,
	"materials_markup_bps" integer NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contractor_rate_cards_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "contractor_rate_cards_party_key" UNIQUE("business_id","party_id"),
	CONSTRAINT "contractor_rate_cards_updated_by_check" CHECK ("contractor_rate_cards"."updated_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "contractor_rate_cards_money_check" CHECK ("contractor_rate_cards"."hourly_pence" > 0 and "contractor_rate_cards"."minimum_charge_pence" >= 0 and "contractor_rate_cards"."materials_markup_bps" between 0 and 10000)
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "quote_lines" DROP CONSTRAINT "quote_lines_price_basis_check";--> statement-breakpoint
ALTER TABLE "quote_lines" ADD COLUMN "status" text DEFAULT 'proposed' NOT NULL;--> statement-breakpoint
ALTER TABLE "quote_versions" ADD COLUMN "open_questions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "quote_versions" ADD COLUMN "explanation" text;--> statement-breakpoint
ALTER TABLE "quote_versions" ADD COLUMN "priced_for" text;--> statement-breakpoint
ALTER TABLE "quote_versions" ADD COLUMN "flex_options" jsonb;--> statement-breakpoint
ALTER TABLE "quote_versions" ADD COLUMN "clarification" text;--> statement-breakpoint
ALTER TABLE "quote_versions" ADD COLUMN "clarified_by" text;--> statement-breakpoint
ALTER TABLE "quote_versions" ADD COLUMN "diff" jsonb;--> statement-breakpoint
ALTER TABLE "contractor_rate_cards" ADD CONSTRAINT "contractor_rate_cards_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractor_rate_cards" ADD CONSTRAINT "contractor_rate_cards_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales'));--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_status_check" CHECK ("quote_lines"."status" in ('proposed', 'approved_by_handyman', 'accepted', 'declined'));--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_price_basis_check" CHECK ("quote_lines"."price_basis" in ('model', 'catalogue', 'fixed_tier', 'reference', 'scaled', 'rate_card'));--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_clarified_check" CHECK (("quote_versions"."clarification" is null) = ("quote_versions"."clarified_by" is null));--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_clarified_by_check" CHECK ("quote_versions"."clarified_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$');--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_priced_for_check" CHECK ("quote_versions"."priced_for" is null or "quote_versions"."priced_for" like 'party:%');