CREATE TABLE "commitments" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source_key" text NOT NULL,
	"callback_key" text,
	"job_id" uuid,
	"conversation_id" uuid,
	"home_visit_id" uuid,
	"accountable_role" text NOT NULL,
	"holder" text NOT NULL,
	"holder_party_id" uuid,
	"original_due_at" timestamp with time zone NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"due_basis" text NOT NULL,
	"next_action_id" text NOT NULL,
	"closing_evidence" text,
	"acknowledgement" text DEFAULT 'none' NOT NULL,
	"acknowledged_by" text,
	"acknowledged_at" timestamp with time zone,
	"state" text DEFAULT 'open' NOT NULL,
	"opened_by" text NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commitments_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "commitments_source_key" UNIQUE("business_id","source_key"),
	CONSTRAINT "commitments_callback_key" UNIQUE("business_id","callback_key"),
	CONSTRAINT "commitments_callback_key_check" CHECK (("commitments"."kind" = 'callback') = ("commitments"."callback_key" is not null)),
	CONSTRAINT "commitments_kind_check" CHECK ("commitments"."kind" in ('card', 'callback')),
	CONSTRAINT "commitments_role_check" CHECK ("commitments"."accountable_role" in ('owner', 'admin', 'operator', 'contractor', 'customer', 'landlord', 'tenant')),
	CONSTRAINT "commitments_holder_check" CHECK ("commitments"."holder" in ('scoping', 'quoted', 'job_day', 'landlord', 'booking', 'aftercare', 'money', 'team', 'watch', 'outreach_prep', 'growth', 'rules', 'seat:calls', 'seat:complaints', 'seat:outreach', 'seat:sign_offs')),
	CONSTRAINT "commitments_due_basis_check" CHECK ("commitments"."due_basis" in ('agreed', 'review_target')),
	CONSTRAINT "commitments_next_action_check" CHECK ("commitments"."next_action_id" in ('call_back', 'review_quote', 'decide_refund', 'check_payment', 'resolve_card')),
	CONSTRAINT "commitments_ack_check" CHECK ("commitments"."acknowledgement" in ('none', 'pending', 'acknowledged')),
	CONSTRAINT "commitments_state_check" CHECK ("commitments"."state" in ('open', 'taken', 'held', 'waiting', 'arrived', 'approved', 'declined', 'offline', 'paused', 'closed')),
	CONSTRAINT "commitments_about_check" CHECK ("commitments"."job_id" is not null or "commitments"."conversation_id" is not null or "commitments"."home_visit_id" is not null),
	CONSTRAINT "commitments_source_check" CHECK ("commitments"."source_key" ~ '^card:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "commitments_evidence_check" CHECK ("commitments"."closing_evidence" is null or "commitments"."closing_evidence" ~ '^card:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:resolved:(?:assigned|approved|declined|refunded|checked|sent|reconciled|cleared|reversed)$'),
	CONSTRAINT "commitments_closed_check" CHECK (("commitments"."state" = 'closed') = ("commitments"."closing_evidence" is not null) and ("commitments"."state" = 'closed') = ("commitments"."closed_at" is not null)),
	CONSTRAINT "commitments_ack_by_check" CHECK (("commitments"."acknowledgement" = 'acknowledged') = ("commitments"."acknowledged_by" is not null and "commitments"."acknowledged_at" is not null)),
	CONSTRAINT "commitments_opened_by_check" CHECK ("commitments"."opened_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "commitments_acknowledged_by_check" CHECK ("commitments"."acknowledged_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$')
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_conversation_fk" FOREIGN KEY ("business_id","conversation_id") REFERENCES "public"."conversations"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_home_visit_fk" FOREIGN KEY ("business_id","home_visit_id") REFERENCES "public"."home_visits"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_holder_party_fk" FOREIGN KEY ("business_id","holder_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commitments_open_idx" ON "commitments" USING btree ("business_id","due_at") WHERE "commitments"."state" <> 'closed';--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'on_call_nights', 'night_visits', 'agreed_pay', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'growth_drafts', 'page_records', 'search_console_reads', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'email_log', 'landlords', 'landlord_notes', 'tenancies', 'home_papers', 'gas_cards', 'home_issues', 'home_places', 'home_items', 'home_visits', 'home_visit_checks', 'landlord_plans', 'landlord_recaps', 'landlord_plan_homes', 'landlord_charges', 'notes', 'spam_tags', 'desk_score_days', 'desk_chat_marks', 'merchant_branches', 'supplier_orders', 'supplier_order_lines', 'handyman_abilities', 'commitments'));