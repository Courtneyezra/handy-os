CREATE TABLE "setting_proposals" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"setting_id" text NOT NULL,
	"signer" text NOT NULL,
	"edit" jsonb NOT NULL,
	"base" jsonb NOT NULL,
	"preview" jsonb NOT NULL,
	"reason" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"proposed_by" text NOT NULL,
	"proposed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	CONSTRAINT "setting_proposals_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "setting_proposals_status_check" CHECK ("setting_proposals"."status" in ('pending', 'approved', 'declined', 'withdrawn', 'stale')),
	CONSTRAINT "setting_proposals_signer_check" CHECK ("setting_proposals"."signer" in ('ben', 'second_signer')),
	CONSTRAINT "setting_proposals_proposed_by_check" CHECK ("setting_proposals"."proposed_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "setting_proposals_reason_check" CHECK ("setting_proposals"."reason" is null or length("setting_proposals"."reason") between 1 and 500),
	CONSTRAINT "setting_proposals_decided_check" CHECK (("setting_proposals"."status" = 'pending') = ("setting_proposals"."decided_at" is null))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "setting_versions" ADD COLUMN "cosigned_by" text;--> statement-breakpoint
ALTER TABLE "setting_proposals" ADD CONSTRAINT "setting_proposals_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "setting_proposals_pending_key" ON "setting_proposals" USING btree ("business_id","setting_id") WHERE "setting_proposals"."status" = 'pending';--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals'));--> statement-breakpoint
ALTER TABLE "setting_versions" ADD CONSTRAINT "setting_versions_cosigned_by_check" CHECK ("setting_versions"."cosigned_by" is null or ("setting_versions"."cosigned_by" ~ '^party:' and "setting_versions"."cosigned_by" <> "setting_versions"."changed_by"));