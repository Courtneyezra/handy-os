CREATE TABLE "effect_intents" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"effect_key" text NOT NULL,
	"kind" text NOT NULL,
	"operation" text NOT NULL,
	"subject_ref" text NOT NULL,
	"amount_pence" integer,
	"destination_party_id" uuid,
	"provider" text NOT NULL,
	"state" text DEFAULT 'intent' NOT NULL,
	"submissions" integer DEFAULT 0 NOT NULL,
	"provider_reference" text,
	"local_receipt" text,
	"receipts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "effect_intents_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "effect_intents_key" UNIQUE("business_id","effect_key"),
	CONSTRAINT "effect_intents_kind_check" CHECK ("effect_intents"."kind" in ('message', 'charge', 'refund')),
	CONSTRAINT "effect_intents_state_check" CHECK ("effect_intents"."state" in ('intent', 'submitting', 'submitted_unknown', 'confirmed', 'failed')),
	CONSTRAINT "effect_intents_key_check" CHECK (btrim("effect_intents"."effect_key") <> ''),
	CONSTRAINT "effect_intents_once_check" CHECK ("effect_intents"."submissions" between 0 and 1),
	CONSTRAINT "effect_intents_amount_check" CHECK (("effect_intents"."kind" = 'message') = ("effect_intents"."amount_pence" is null) and ("effect_intents"."amount_pence" is null or "effect_intents"."amount_pence" > 0)),
	CONSTRAINT "effect_intents_state_submissions_check" CHECK (("effect_intents"."state" = 'intent') = ("effect_intents"."submissions" = 0))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "effect_intents" ADD CONSTRAINT "effect_intents_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "effect_intents" ADD CONSTRAINT "effect_intents_destination_fk" FOREIGN KEY ("business_id","destination_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "effect_intents_held_idx" ON "effect_intents" USING btree ("business_id","updated_at") WHERE "effect_intents"."state" in ('submitting', 'submitted_unknown');--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'on_call_nights', 'night_visits', 'agreed_pay', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'growth_drafts', 'page_records', 'search_console_reads', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'email_log', 'landlords', 'landlord_notes', 'tenancies', 'home_papers', 'gas_cards', 'home_issues', 'home_places', 'home_items', 'home_visits', 'home_visit_checks', 'landlord_plans', 'landlord_recaps', 'landlord_plan_homes', 'landlord_charges', 'notes', 'spam_tags', 'desk_score_days', 'desk_chat_marks', 'merchant_branches', 'supplier_orders', 'supplier_order_lines', 'handyman_abilities', 'commitments', 'effect_intents'));