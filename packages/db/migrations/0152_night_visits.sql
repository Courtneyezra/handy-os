CREATE TABLE "night_visits" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"visit_job_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"checkout_id" uuid,
	"status" text NOT NULL,
	"chain" jsonb NOT NULL,
	"asked" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"offered_to" uuid,
	"offer_expires_at" timestamp with time zone,
	"ben_alerted_at" timestamp with time zone,
	"pending_by" uuid,
	"pending_arrival_at" timestamp with time zone,
	"handyman_party_id" uuid,
	"arrival_at" timestamp with time zone,
	"minutes" integer NOT NULL,
	"price_pence" integer NOT NULL,
	"reported_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"reached_at" timestamp with time zone,
	"safe_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "night_visits_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "night_visits_visit_job_key" UNIQUE("business_id","visit_job_id"),
	CONSTRAINT "night_visits_job_key" UNIQUE("business_id","job_id"),
	CONSTRAINT "night_visits_status_check" CHECK ("night_visits"."status" in ('offered', 'with_ben', 'accepted', 'reached', 'safe', 'off')),
	CONSTRAINT "night_visits_stage_check" CHECK (("night_visits"."accepted_at" is null) = ("night_visits"."handyman_party_id" is null) and ("night_visits"."accepted_at" is null) = ("night_visits"."arrival_at" is null) and ("night_visits"."reached_at" is null or "night_visits"."accepted_at" is not null) and ("night_visits"."safe_at" is null or "night_visits"."reached_at" is not null)),
	CONSTRAINT "night_visits_price_check" CHECK ("night_visits"."minutes" > 0 and "night_visits"."price_pence" > 0)
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "night_visits" ADD CONSTRAINT "night_visits_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "night_visits" ADD CONSTRAINT "night_visits_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "night_visits" ADD CONSTRAINT "night_visits_visit_job_fk" FOREIGN KEY ("business_id","visit_job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "night_visits" ADD CONSTRAINT "night_visits_pending_fk" FOREIGN KEY ("business_id","pending_by") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "night_visits" ADD CONSTRAINT "night_visits_property_fk" FOREIGN KEY ("business_id","property_id") REFERENCES "public"."properties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "night_visits" ADD CONSTRAINT "night_visits_plan_fk" FOREIGN KEY ("business_id","plan_id") REFERENCES "public"."landlord_plans"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "night_visits" ADD CONSTRAINT "night_visits_offered_fk" FOREIGN KEY ("business_id","offered_to") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "night_visits" ADD CONSTRAINT "night_visits_handyman_fk" FOREIGN KEY ("business_id","handyman_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "night_visits_home_idx" ON "night_visits" USING btree ("business_id","property_id","reported_at");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'on_call_nights', 'night_visits', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'landlords', 'landlord_notes', 'tenancies', 'home_papers', 'home_issues', 'home_places', 'home_items', 'home_visits', 'home_visit_checks', 'landlord_plans', 'landlord_plan_homes', 'landlord_charges'));