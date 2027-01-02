CREATE TABLE "treg_calls" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job" text NOT NULL,
	"run_on" date NOT NULL,
	"tool" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"outcome" text NOT NULL,
	"refusal" text,
	"status" integer,
	"charge_micro" integer DEFAULT 0 NOT NULL,
	"call_id" text,
	"partial" boolean DEFAULT false NOT NULL,
	"shown_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "treg_calls_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "treg_calls_outcome_check" CHECK ("treg_calls"."outcome" in ('reserved', 'ok', 'capped', 'refused', 'failed', 'held')),
	CONSTRAINT "treg_calls_charge_check" CHECK ("treg_calls"."charge_micro" >= 0),
	CONSTRAINT "treg_calls_refusal_check" CHECK (("treg_calls"."outcome" = 'refused') = ("treg_calls"."refusal" is not null))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "treg_calls" ADD CONSTRAINT "treg_calls_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "treg_calls_key_open" ON "treg_calls" USING btree ("business_id","idempotency_key") WHERE "treg_calls"."outcome" in ('reserved', 'held');--> statement-breakpoint
CREATE INDEX "treg_calls_month" ON "treg_calls" USING btree ("business_id","run_on");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'on_call_nights', 'night_visits', 'agreed_pay', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'growth_drafts', 'page_records', 'search_console_reads', 'maps_rank_runs', 'maps_rank_points', 'page_indexing_reads', 'page_indexing_weeks', 'treg_calls', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'email_log', 'landlords', 'landlord_notes', 'tenancies', 'home_papers', 'gas_cards', 'home_issues', 'home_places', 'home_items', 'home_visits', 'home_visit_checks', 'landlord_plans', 'landlord_recaps', 'landlord_plan_homes', 'landlord_charges', 'notes', 'spam_tags', 'desk_score_days', 'desk_chat_marks', 'merchant_branches', 'supplier_orders', 'supplier_order_lines', 'handyman_abilities', 'job_parts', 'commitments', 'effect_intents', 'access_grants'));