CREATE TABLE "gap_offers" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"contractor_party_id" uuid NOT NULL,
	"hold_booking_id" uuid NOT NULL,
	"day" date NOT NULL,
	"slot" text NOT NULL,
	"asked_day" date NOT NULL,
	"asked_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gap_offers_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "gap_offers_status_check" CHECK ("gap_offers"."status" in ('pending', 'accepted', 'declined', 'lapsed', 'void', 'unsent')),
	CONSTRAINT "gap_offers_slot_check" CHECK ("gap_offers"."slot" in ('am', 'pm', 'full_day')),
	CONSTRAINT "gap_offers_closed_check" CHECK (("gap_offers"."status" = 'pending') = ("gap_offers"."closed_at" is null))
);
--> statement-breakpoint
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_released_reason_check";--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "gap_offers" ADD CONSTRAINT "gap_offers_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gap_offers" ADD CONSTRAINT "gap_offers_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gap_offers" ADD CONSTRAINT "gap_offers_claim_fk" FOREIGN KEY ("business_id","claim_id") REFERENCES "public"."job_claims"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gap_offers" ADD CONSTRAINT "gap_offers_contractor_fk" FOREIGN KEY ("business_id","contractor_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gap_offers" ADD CONSTRAINT "gap_offers_hold_fk" FOREIGN KEY ("business_id","hold_booking_id") REFERENCES "public"."bookings"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "gap_offers_once_a_day_key" ON "gap_offers" USING btree ("business_id","job_id","asked_day") WHERE "gap_offers"."status" <> 'unsent';--> statement-breakpoint
CREATE UNIQUE INDEX "gap_offers_pending_key" ON "gap_offers" USING btree ("business_id","job_id") WHERE "gap_offers"."status" = 'pending';--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_released_reason_check" CHECK ("bookings"."released_reason" in ('replaced', 'payment_failed', 'slot_taken', 'offer_not_picked', 'offer_lapsed', 'claim_dropped', 'gap_not_taken'));--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts'));