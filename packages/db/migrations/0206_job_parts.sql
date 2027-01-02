CREATE TABLE "job_parts" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"lead_party_id" uuid NOT NULL,
	"partner_party_id" uuid NOT NULL,
	"day" date NOT NULL,
	"slot" text NOT NULL,
	"minutes" integer NOT NULL,
	"line_ids" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_parts_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "job_parts_job_key" UNIQUE("business_id","job_id"),
	CONSTRAINT "job_parts_slot_check" CHECK ("job_parts"."slot" in ('am', 'pm', 'full_day', 'evening')),
	CONSTRAINT "job_parts_team_check" CHECK ("job_parts"."lead_party_id" <> "job_parts"."partner_party_id"),
	CONSTRAINT "job_parts_minutes_check" CHECK ("job_parts"."minutes" > 0 and jsonb_array_length("job_parts"."line_ids") > 0)
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "job_parts" ADD CONSTRAINT "job_parts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_parts" ADD CONSTRAINT "job_parts_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_parts" ADD CONSTRAINT "job_parts_booking_fk" FOREIGN KEY ("business_id","booking_id") REFERENCES "public"."bookings"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_parts" ADD CONSTRAINT "job_parts_lead_fk" FOREIGN KEY ("business_id","lead_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_parts" ADD CONSTRAINT "job_parts_partner_fk" FOREIGN KEY ("business_id","partner_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_parts_partner_idx" ON "job_parts" USING btree ("business_id","partner_party_id","day");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'on_call_nights', 'night_visits', 'agreed_pay', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'growth_drafts', 'page_records', 'search_console_reads', 'maps_rank_runs', 'maps_rank_points', 'page_indexing_reads', 'page_indexing_weeks', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'email_log', 'landlords', 'landlord_notes', 'tenancies', 'home_papers', 'gas_cards', 'home_issues', 'home_places', 'home_items', 'home_visits', 'home_visit_checks', 'landlord_plans', 'landlord_recaps', 'landlord_plan_homes', 'landlord_charges', 'notes', 'spam_tags', 'desk_score_days', 'desk_chat_marks', 'merchant_branches', 'supplier_orders', 'supplier_order_lines', 'handyman_abilities', 'job_parts', 'commitments', 'effect_intents', 'access_grants'));