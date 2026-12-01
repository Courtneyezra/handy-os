CREATE TABLE "inbound_receipts" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"provider_message_id" text NOT NULL,
	"sender" text,
	"recipient" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"profile_name" text,
	"media" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"failure" text,
	"received_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone,
	"redacted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbound_receipts_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "inbound_receipts_message_key" UNIQUE("business_id","channel","provider_message_id"),
	CONSTRAINT "inbound_receipts_channel_check" CHECK ("inbound_receipts"."channel" in ('whatsapp', 'sms')),
	CONSTRAINT "inbound_receipts_status_check" CHECK ("inbound_receipts"."status" in ('pending', 'recorded', 'refused', 'failed')),
	CONSTRAINT "inbound_receipts_content_check" CHECK (("inbound_receipts"."redacted_at" is null) = ("inbound_receipts"."sender" is not null)),
	CONSTRAINT "inbound_receipts_sender_check" CHECK ("inbound_receipts"."sender" ~ '^\+[1-9][0-9]{7,14}$'),
	CONSTRAINT "inbound_receipts_settled_check" CHECK (("inbound_receipts"."status" = 'pending') = ("inbound_receipts"."settled_at" is null))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "event_outbox" ADD COLUMN "claim_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "inbound_receipts" ADD CONSTRAINT "inbound_receipts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbound_receipts_held_idx" ON "inbound_receipts" USING btree ("business_id","received_at") WHERE "inbound_receipts"."redacted_at" is null;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'inbound_receipts'));