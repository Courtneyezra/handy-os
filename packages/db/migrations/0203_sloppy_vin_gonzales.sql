CREATE TABLE "page_indexing_reads" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"run_on" date NOT NULL,
	"host" text NOT NULL,
	"path" text NOT NULL,
	"in_google" boolean NOT NULL,
	"coverage_state" text,
	"last_crawl_at" timestamp with time zone,
	"site_fault" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_indexing_reads_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "page_indexing_reads_host_check" CHECK ("page_indexing_reads"."host" in ('site', 'www'))
);
--> statement-breakpoint
CREATE TABLE "page_indexing_weeks" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"run_on" date NOT NULL,
	"news" jsonb NOT NULL,
	"shown_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_indexing_weeks_business_id_id_pk" PRIMARY KEY("business_id","id")
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "page_indexing_reads" ADD CONSTRAINT "page_indexing_reads_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_indexing_weeks" ADD CONSTRAINT "page_indexing_weeks_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "page_indexing_reads_page_key" ON "page_indexing_reads" USING btree ("business_id","run_on","host","path");--> statement-breakpoint
CREATE UNIQUE INDEX "page_indexing_weeks_run_key" ON "page_indexing_weeks" USING btree ("business_id","run_on");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'on_call_nights', 'night_visits', 'agreed_pay', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'growth_drafts', 'page_records', 'search_console_reads', 'maps_rank_runs', 'maps_rank_points', 'page_indexing_reads', 'page_indexing_weeks', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'email_log', 'landlords', 'landlord_notes', 'tenancies', 'home_papers', 'gas_cards', 'home_issues', 'home_places', 'home_items', 'home_visits', 'home_visit_checks', 'landlord_plans', 'landlord_recaps', 'landlord_plan_homes', 'landlord_charges', 'notes', 'spam_tags', 'desk_score_days', 'desk_chat_marks', 'merchant_branches', 'supplier_orders', 'supplier_order_lines', 'handyman_abilities', 'commitments', 'effect_intents', 'access_grants'));