CREATE TABLE "google_reviews" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"review_key" text NOT NULL,
	"stars" integer NOT NULL,
	"reviewed_on" date NOT NULL,
	"reviewer_name" text,
	"words" text,
	"state" text DEFAULT 'new' NOT NULL,
	"growth_draft_id" uuid,
	"reply" text,
	"closed_at" timestamp with time zone,
	"redacted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "google_reviews_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "google_reviews_state_check" CHECK ("google_reviews"."state" in ('new', 'drafted', 'with_seat', 'approved', 'posted', 'declined', 'answered')),
	CONSTRAINT "google_reviews_stars_check" CHECK ("google_reviews"."stars" between 1 and 5),
	CONSTRAINT "google_reviews_closed_check" CHECK (("google_reviews"."state" in ('posted', 'declined', 'answered')) = ("google_reviews"."closed_at" is not null)),
	CONSTRAINT "google_reviews_redacted_check" CHECK ("google_reviews"."redacted_at" is null or ("google_reviews"."closed_at" is not null and "google_reviews"."reviewer_name" is null and "google_reviews"."words" is null and "google_reviews"."reply" is null))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "exceptions" DROP CONSTRAINT "exceptions_about_check";--> statement-breakpoint
ALTER TABLE "growth_drafts" DROP CONSTRAINT "growth_drafts_kind_check";--> statement-breakpoint
ALTER TABLE "exceptions" ADD COLUMN "google_review_id" uuid;--> statement-breakpoint
ALTER TABLE "google_reviews" ADD CONSTRAINT "google_reviews_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "google_reviews" ADD CONSTRAINT "google_reviews_growth_draft_fk" FOREIGN KEY ("business_id","growth_draft_id") REFERENCES "public"."growth_drafts"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "google_reviews_key_idx" ON "google_reviews" USING btree ("business_id","review_key");--> statement-breakpoint
CREATE INDEX "google_reviews_state_idx" ON "google_reviews" USING btree ("business_id","state");--> statement-breakpoint
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_google_review_fk" FOREIGN KEY ("business_id","google_review_id") REFERENCES "public"."google_reviews"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'on_call_nights', 'night_visits', 'agreed_pay', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'site_quotes', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'growth_drafts', 'google_reviews', 'page_records', 'search_console_reads', 'maps_rank_runs', 'maps_rank_points', 'page_indexing_reads', 'page_indexing_weeks', 'treg_calls', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'email_log', 'landlords', 'landlord_notes', 'tenancies', 'home_papers', 'gas_cards', 'home_issues', 'home_places', 'home_items', 'home_visits', 'home_visit_checks', 'landlord_plans', 'landlord_recaps', 'landlord_plan_homes', 'landlord_charges', 'notes', 'spam_tags', 'desk_score_days', 'desk_chat_marks', 'merchant_branches', 'supplier_orders', 'supplier_order_lines', 'handyman_abilities', 'job_parts', 'commitments', 'effect_intents', 'access_grants'));--> statement-breakpoint
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_about_check" CHECK ("exceptions"."job_id" is not null or "exceptions"."conversation_id" is not null or "exceptions"."home_visit_id" is not null or "exceptions"."google_review_id" is not null);--> statement-breakpoint
ALTER TABLE "growth_drafts" ADD CONSTRAINT "growth_drafts_kind_check" CHECK ("growth_drafts"."kind" in ('page', 'offer', 'review_reply'));