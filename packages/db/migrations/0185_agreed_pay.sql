CREATE TABLE "agreed_pay" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"assignment_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"contractor_party_id" uuid NOT NULL,
	"quote_version_id" uuid NOT NULL,
	"labour_pence" integer NOT NULL,
	"route_band_pence" integer DEFAULT 0 NOT NULL,
	"gift_pence" integer DEFAULT 0 NOT NULL,
	"basis" text NOT NULL,
	"revision" integer NOT NULL,
	"pay_rule" text NOT NULL,
	"pay_rule_version" integer DEFAULT 0 NOT NULL,
	"agreed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "agreed_pay_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "agreed_pay_basis_check" CHECK ("agreed_pay"."basis" in ('assigned', 'quote_revised', 'backfilled')),
	CONSTRAINT "agreed_pay_rule_check" CHECK ("agreed_pay"."pay_rule" in ('rate_card', 'tiers', 'share')),
	CONSTRAINT "agreed_pay_pence_check" CHECK ("agreed_pay"."labour_pence" >= 0 and "agreed_pay"."route_band_pence" >= 0 and "agreed_pay"."gift_pence" >= 0 and "agreed_pay"."pay_rule_version" >= 0 and "agreed_pay"."revision" >= 1)
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "agreed_pay" ADD CONSTRAINT "agreed_pay_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreed_pay" ADD CONSTRAINT "agreed_pay_assignment_fk" FOREIGN KEY ("business_id","assignment_id") REFERENCES "public"."assignments"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreed_pay" ADD CONSTRAINT "agreed_pay_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreed_pay" ADD CONSTRAINT "agreed_pay_contractor_party_fk" FOREIGN KEY ("business_id","contractor_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreed_pay" ADD CONSTRAINT "agreed_pay_quote_version_fk" FOREIGN KEY ("business_id","quote_version_id") REFERENCES "public"."quote_versions"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agreed_pay_job_idx" ON "agreed_pay" USING btree ("business_id","job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agreed_pay_revision_uq" ON "agreed_pay" USING btree ("business_id","assignment_id","revision");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'on_call_nights', 'night_visits', 'agreed_pay', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'growth_drafts', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'email_log', 'landlords', 'landlord_notes', 'tenancies', 'home_papers', 'gas_cards', 'home_issues', 'home_places', 'home_items', 'home_visits', 'home_visit_checks', 'landlord_plans', 'landlord_recaps', 'landlord_plan_homes', 'landlord_charges', 'notes', 'spam_tags', 'merchant_branches', 'supplier_orders', 'supplier_order_lines', 'handyman_abilities'));