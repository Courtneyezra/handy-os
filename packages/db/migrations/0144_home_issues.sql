CREATE TABLE "home_issues" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"landlord_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"tenant_party_id" uuid,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"title" text NOT NULL,
	"job_id" uuid,
	"visit_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	"redacted_at" timestamp with time zone,
	CONSTRAINT "home_issues_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "home_issues_kind_check" CHECK ("home_issues"."kind" in ('sorted', 'wish')),
	CONSTRAINT "home_issues_status_check" CHECK ("home_issues"."status" in ('sorted', 'reopened', 'wished', 'next_visit', 'done', 'priced', 'dismissed')),
	CONSTRAINT "home_issues_created_by_check" CHECK ("home_issues"."created_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "home_issues_status_kind_check" CHECK (("home_issues"."kind" = 'sorted' and "home_issues"."status" in ('sorted', 'reopened')) or ("home_issues"."kind" = 'wish' and "home_issues"."status" in ('wished', 'next_visit', 'done', 'priced', 'dismissed'))),
	CONSTRAINT "home_issues_visit_check" CHECK (("home_issues"."status" = 'next_visit' and "home_issues"."visit_id" is not null) or ("home_issues"."status" = 'wished' and "home_issues"."visit_id" is null) or "home_issues"."status" not in ('next_visit', 'wished'))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "home_issues" ADD CONSTRAINT "home_issues_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_issues" ADD CONSTRAINT "home_issues_landlord_fk" FOREIGN KEY ("business_id","landlord_id") REFERENCES "public"."landlords"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_issues" ADD CONSTRAINT "home_issues_property_fk" FOREIGN KEY ("business_id","property_id") REFERENCES "public"."properties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_issues" ADD CONSTRAINT "home_issues_tenant_fk" FOREIGN KEY ("business_id","tenant_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_issues" ADD CONSTRAINT "home_issues_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_issues" ADD CONSTRAINT "home_issues_visit_fk" FOREIGN KEY ("business_id","visit_id") REFERENCES "public"."home_visits"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "home_issues_home_idx" ON "home_issues" USING btree ("business_id","property_id");--> statement-breakpoint
CREATE UNIQUE INDEX "home_issues_sorted_job_key" ON "home_issues" USING btree ("business_id","job_id") WHERE "home_issues"."kind" = 'sorted' and "home_issues"."job_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "home_issues_open_wish_key" ON "home_issues" USING btree ("business_id","property_id","title") WHERE "home_issues"."status" in ('wished', 'next_visit') and "home_issues"."redacted_at" is null;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'landlords', 'landlord_notes', 'tenancies', 'home_papers', 'home_issues', 'home_visits', 'home_visit_checks', 'landlord_plans', 'landlord_plan_homes', 'landlord_charges'));