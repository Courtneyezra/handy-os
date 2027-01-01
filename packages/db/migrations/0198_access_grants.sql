CREATE TABLE "access_grants" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"holder_party_id" uuid NOT NULL,
	"subjects" jsonb NOT NULL,
	"operations" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"valid_from" timestamp with time zone NOT NULL,
	"valid_until" timestamp with time zone,
	"scope" text,
	"granted_by" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_grants_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "access_grants_granted_by_check" CHECK ("access_grants"."granted_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "access_grants_revoked_by_check" CHECK ("access_grants"."revoked_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "access_grants_shape_check" CHECK (jsonb_typeof("access_grants"."subjects") = 'array' and jsonb_array_length("access_grants"."subjects") >= 1 and jsonb_typeof("access_grants"."operations") = 'array' and jsonb_array_length("access_grants"."operations") >= 1 and "access_grants"."version" >= 1),
	CONSTRAINT "access_grants_window_check" CHECK (("access_grants"."valid_until" is null or "access_grants"."valid_until" > "access_grants"."valid_from") and ("access_grants"."revoked_at" is null) = ("access_grants"."revoked_by" is null))
);
--> statement-breakpoint
ALTER TABLE "commitments" DROP CONSTRAINT "commitments_kind_check";--> statement-breakpoint
ALTER TABLE "commitments" DROP CONSTRAINT "commitments_holder_check";--> statement-breakpoint
ALTER TABLE "commitments" DROP CONSTRAINT "commitments_next_action_check";--> statement-breakpoint
ALTER TABLE "commitments" DROP CONSTRAINT "commitments_source_check";--> statement-breakpoint
ALTER TABLE "commitments" DROP CONSTRAINT "commitments_evidence_check";--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_holder_fk" FOREIGN KEY ("business_id","holder_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_grants_holder_idx" ON "access_grants" USING btree ("business_id","holder_party_id");--> statement-breakpoint
ALTER TABLE "role_assignments" DROP COLUMN "scopes";--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_kind_check" CHECK ("commitments"."kind" in ('card', 'callback', 'night_report'));--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_holder_check" CHECK ("commitments"."holder" in ('scoping', 'quoted', 'job_day', 'landlord', 'booking', 'aftercare', 'money', 'team', 'watch', 'outreach_prep', 'growth', 'rules', 'seat:calls', 'seat:complaints', 'seat:night_duty', 'seat:outreach', 'seat:sign_offs'));--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_next_action_check" CHECK ("commitments"."next_action_id" in ('call_back', 'review_quote', 'decide_refund', 'check_payment', 'resolve_card', 'make_safe'));--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_source_check" CHECK ("commitments"."source_key" ~ '^(?:card|job):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_evidence_check" CHECK ("commitments"."closing_evidence" is null or "commitments"."closing_evidence" ~ '^(?:card:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:resolved:(?:assigned|approved|declined|refunded|checked|sent|reconciled|cleared|reversed)|night_visit:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:made_safe|job:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:closed_no_visit:(?:tenant_confirms_safe|problem_stopped|tenant_sorted_it))$');--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'on_call_nights', 'night_visits', 'agreed_pay', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'growth_drafts', 'page_records', 'search_console_reads', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'email_log', 'landlords', 'landlord_notes', 'tenancies', 'home_papers', 'gas_cards', 'home_issues', 'home_places', 'home_items', 'home_visits', 'home_visit_checks', 'landlord_plans', 'landlord_recaps', 'landlord_plan_homes', 'landlord_charges', 'notes', 'spam_tags', 'desk_score_days', 'desk_chat_marks', 'merchant_branches', 'supplier_orders', 'supplier_order_lines', 'handyman_abilities', 'commitments', 'effect_intents', 'access_grants'));