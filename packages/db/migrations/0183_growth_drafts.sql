CREATE TABLE "growth_drafts" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"fields" jsonb NOT NULL,
	"original_fields" jsonb,
	"reason" jsonb NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"verdict_reason" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lapses_at" timestamp with time zone NOT NULL,
	CONSTRAINT "growth_drafts_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "growth_drafts_kind_check" CHECK ("growth_drafts"."kind" in ('page', 'offer')),
	CONSTRAINT "growth_drafts_state_check" CHECK ("growth_drafts"."state" in ('waiting', 'approved', 'changed', 'rejected', 'lapsed')),
	CONSTRAINT "growth_drafts_decided_by_check" CHECK ("growth_drafts"."decided_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "growth_drafts_lapse_check" CHECK ("growth_drafts"."lapses_at" > "growth_drafts"."created_at"),
	CONSTRAINT "growth_drafts_decided_check" CHECK (("growth_drafts"."state" = 'waiting') = ("growth_drafts"."decided_at" is null)),
	CONSTRAINT "growth_drafts_original_check" CHECK (("growth_drafts"."state" = 'changed') = ("growth_drafts"."original_fields" is not null)),
	CONSTRAINT "growth_drafts_reject_check" CHECK ("growth_drafts"."state" <> 'rejected' or ("growth_drafts"."verdict_reason" is not null and length("growth_drafts"."verdict_reason") between 1 and 300))
);
--> statement-breakpoint
ALTER TABLE "decision_rationales" DROP CONSTRAINT "decision_rationales_subject_check";--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "decision_rationales" ADD COLUMN "growth_draft_id" uuid;--> statement-breakpoint
ALTER TABLE "growth_drafts" ADD CONSTRAINT "growth_drafts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "growth_drafts_state_idx" ON "growth_drafts" USING btree ("business_id","state","created_at");--> statement-breakpoint
ALTER TABLE "decision_rationales" ADD CONSTRAINT "decision_rationales_growth_draft_fk" FOREIGN KEY ("business_id","growth_draft_id") REFERENCES "public"."growth_drafts"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_rationales" ADD CONSTRAINT "decision_rationales_subject_check" CHECK (("decision_rationales"."case_file_id" is not null)::int + ("decision_rationales"."turn_id" is not null)::int + ("decision_rationales"."growth_draft_id" is not null)::int = 1);--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'on_call_nights', 'night_visits', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'growth_drafts', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'email_log', 'landlords', 'landlord_notes', 'tenancies', 'home_papers', 'gas_cards', 'home_issues', 'home_places', 'home_items', 'home_visits', 'home_visit_checks', 'landlord_plans', 'landlord_recaps', 'landlord_plan_homes', 'landlord_charges', 'notes', 'spam_tags', 'merchant_branches', 'supplier_orders', 'supplier_order_lines', 'handyman_abilities'));