CREATE TABLE "maps_rank_points" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"search" text NOT NULL,
	"grid_row" integer NOT NULL,
	"grid_col" integer NOT NULL,
	"rank" integer,
	"result_count" integer NOT NULL,
	"first_place_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "maps_rank_points_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "maps_rank_points_grid_check" CHECK ("maps_rank_points"."grid_row" between 0 and 4 and "maps_rank_points"."grid_col" between 0 and 4),
	CONSTRAINT "maps_rank_points_rank_check" CHECK ("maps_rank_points"."rank" is null or "maps_rank_points"."rank" >= 1)
);
--> statement-breakpoint
CREATE TABLE "maps_rank_runs" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"run_on" date NOT NULL,
	"state" text NOT NULL,
	"searches" integer NOT NULL,
	"shown_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "maps_rank_runs_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "maps_rank_runs_state_check" CHECK ("maps_rank_runs"."state" in ('read', 'capped')),
	CONSTRAINT "maps_rank_runs_searches_check" CHECK ("maps_rank_runs"."searches" >= 0 and ("maps_rank_runs"."state" = 'read' or "maps_rank_runs"."searches" = 0))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "maps_rank_points" ADD CONSTRAINT "maps_rank_points_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maps_rank_points" ADD CONSTRAINT "maps_rank_points_run_fk" FOREIGN KEY ("business_id","run_id") REFERENCES "public"."maps_rank_runs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maps_rank_runs" ADD CONSTRAINT "maps_rank_runs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "maps_rank_points_point_key" ON "maps_rank_points" USING btree ("business_id","run_id","search","grid_row","grid_col");--> statement-breakpoint
CREATE UNIQUE INDEX "maps_rank_runs_run_key" ON "maps_rank_runs" USING btree ("business_id","run_on");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'on_call_nights', 'night_visits', 'agreed_pay', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'growth_drafts', 'page_records', 'search_console_reads', 'maps_rank_runs', 'maps_rank_points', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'email_log', 'landlords', 'landlord_notes', 'tenancies', 'home_papers', 'gas_cards', 'home_issues', 'home_places', 'home_items', 'home_visits', 'home_visit_checks', 'landlord_plans', 'landlord_recaps', 'landlord_plan_homes', 'landlord_charges', 'notes', 'spam_tags', 'desk_score_days', 'desk_chat_marks', 'merchant_branches', 'supplier_orders', 'supplier_order_lines', 'handyman_abilities', 'commitments', 'effect_intents', 'access_grants'));