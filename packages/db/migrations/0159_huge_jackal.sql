CREATE TABLE "gas_cards" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"licence_number" text,
	"front_document_id" uuid NOT NULL,
	"back_document_id" uuid NOT NULL,
	"status" text NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"registration_ends_on" date,
	"kind_ends" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"insurance_covers_gas" boolean DEFAULT false NOT NULL,
	"listed_under_handy" boolean DEFAULT false NOT NULL,
	"checked_at" timestamp with time zone,
	"decided_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gas_cards_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "gas_cards_status_check" CHECK ("gas_cards"."status" in ('sent', 'checked', 'refused', 'lapsed')),
	CONSTRAINT "gas_cards_licence_check" CHECK ("gas_cards"."licence_number" is null or "gas_cards"."licence_number" ~ '^[0-9]{7}$'),
	CONSTRAINT "gas_cards_kinds_check" CHECK (jsonb_typeof("gas_cards"."kind_ends") = 'object'),
	CONSTRAINT "gas_cards_checked_check" CHECK ("gas_cards"."status" not in ('checked', 'lapsed') or ("gas_cards"."checked_at" is not null and "gas_cards"."registration_ends_on" is not null and "gas_cards"."insurance_covers_gas" and "gas_cards"."listed_under_handy")),
	CONSTRAINT "gas_cards_decided_by_check" CHECK ("gas_cards"."decided_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$')
);
--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "documents_kind_check";--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "gas_cards" ADD CONSTRAINT "gas_cards_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gas_cards" ADD CONSTRAINT "gas_cards_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gas_cards" ADD CONSTRAINT "gas_cards_front_fk" FOREIGN KEY ("business_id","front_document_id") REFERENCES "public"."documents"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gas_cards" ADD CONSTRAINT "gas_cards_back_fk" FOREIGN KEY ("business_id","back_document_id") REFERENCES "public"."documents"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gas_cards_party_idx" ON "gas_cards" USING btree ("business_id","party_id");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_kind_check" CHECK ("documents"."kind" in ('customer_photo', 'customer_video', 'before', 'after', 'signature', 'invoice_pdf', 'certificate', 'quote_pdf', 'call_recording', 'voice_note_transcript', 'receipt', 'price_photo', 'extra_work_photo', 'extra_work_video', 'profile_photo', 'work_example', 'team_photo', 'visit_photo', 'home_item_photo', 'email_attachment', 'gas_safe_card'));--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'on_call_nights', 'night_visits', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'email_log', 'landlords', 'landlord_notes', 'tenancies', 'home_papers', 'gas_cards', 'home_issues', 'home_places', 'home_items', 'home_visits', 'home_visit_checks', 'landlord_plans', 'landlord_plan_homes', 'landlord_charges'));