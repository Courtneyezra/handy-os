CREATE TABLE "portal_accounts" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"link_token_hash" text,
	"link_expires_at" timestamp with time zone,
	"left_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_accounts_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "portal_accounts_party_key" UNIQUE("business_id","party_id"),
	CONSTRAINT "portal_accounts_link_token_key" UNIQUE("business_id","link_token_hash"),
	CONSTRAINT "portal_accounts_link_check" CHECK (("portal_accounts"."link_token_hash" is null) = ("portal_accounts"."link_expires_at" is null))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "portal_accounts" ADD CONSTRAINT "portal_accounts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_accounts" ADD CONSTRAINT "portal_accounts_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_accounts" ADD CONSTRAINT "portal_accounts_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'on_call_nights', 'night_visits', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'email_log', 'landlords', 'landlord_notes', 'tenancies', 'home_papers', 'gas_cards', 'home_issues', 'home_places', 'home_items', 'home_visits', 'home_visit_checks', 'landlord_plans', 'landlord_recaps', 'landlord_plan_homes', 'landlord_charges', 'notes', 'spam_tags', 'merchant_branches', 'supplier_orders', 'supplier_order_lines', 'portal_accounts'));