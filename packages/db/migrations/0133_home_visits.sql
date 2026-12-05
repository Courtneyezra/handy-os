CREATE TABLE "home_visit_checks" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"visit_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"state" text,
	"note" text DEFAULT '' NOT NULL,
	"photo_id" uuid,
	"before_id" uuid,
	"after_id" uuid,
	"fix_minutes" integer DEFAULT 0 NOT NULL,
	"repair_job_id" uuid,
	"redacted_at" timestamp with time zone,
	CONSTRAINT "home_visit_checks_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "home_visit_checks_position_key" UNIQUE("business_id","visit_id","position"),
	CONSTRAINT "home_visit_checks_kind_check" CHECK ("home_visit_checks"."kind" in ('room', 'smoke_alarm', 'co_alarm', 'damp')),
	CONSTRAINT "home_visit_checks_state_check" CHECK ("home_visit_checks"."state" in ('good', 'fixed', 'needs_work', 'not_here')),
	CONSTRAINT "home_visit_checks_minutes_check" CHECK ("home_visit_checks"."fix_minutes" >= 0 and ("home_visit_checks"."fix_minutes" = 0 or "home_visit_checks"."state" = 'fixed'))
);
--> statement-breakpoint
CREATE TABLE "home_visits" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"landlord_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"status" text NOT NULL,
	"due_on" date NOT NULL,
	"day" date,
	"slot" text,
	"contractor_party_id" uuid,
	"booked_by" text,
	"booked_at" timestamp with time zone,
	"booking_no" integer DEFAULT 0 NOT NULL,
	"notices" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"landlord_told_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"finished_by" uuid,
	"report_token_hash" text,
	"report_expires_at" timestamp with time zone,
	"report_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "home_visits_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "home_visits_report_token_key" UNIQUE("business_id","report_token_hash"),
	CONSTRAINT "home_visits_status_check" CHECK ("home_visits"."status" in ('planned', 'booked', 'done')),
	CONSTRAINT "home_visits_slot_check" CHECK ("home_visits"."slot" in ('am', 'pm')),
	CONSTRAINT "home_visits_booked_by_check" CHECK ("home_visits"."booked_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "home_visits_booking_check" CHECK (("home_visits"."status" = 'planned') = ("home_visits"."day" is null) and ("home_visits"."day" is null) = ("home_visits"."slot" is null) and ("home_visits"."day" is null) = ("home_visits"."contractor_party_id" is null) and ("home_visits"."day" is null) = ("home_visits"."booked_by" is null) and ("home_visits"."day" is null) = ("home_visits"."booked_at" is null) and ("home_visits"."day" is null or "home_visits"."booking_no" > 0)),
	CONSTRAINT "home_visits_finished_check" CHECK (("home_visits"."status" = 'done') = ("home_visits"."finished_at" is not null) and ("home_visits"."finished_at" is null) = ("home_visits"."finished_by" is null) and ("home_visits"."finished_at" is null or "home_visits"."started_at" is not null)),
	CONSTRAINT "home_visits_report_check" CHECK (("home_visits"."report_token_hash" is null) = ("home_visits"."report_expires_at" is null))
);
--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "documents_kind_check";--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "home_visit_checks" ADD CONSTRAINT "home_visit_checks_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_visit_checks" ADD CONSTRAINT "home_visit_checks_visit_fk" FOREIGN KEY ("business_id","visit_id") REFERENCES "public"."home_visits"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_visit_checks" ADD CONSTRAINT "home_visit_checks_photo_fk" FOREIGN KEY ("business_id","photo_id") REFERENCES "public"."documents"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_visit_checks" ADD CONSTRAINT "home_visit_checks_before_fk" FOREIGN KEY ("business_id","before_id") REFERENCES "public"."documents"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_visit_checks" ADD CONSTRAINT "home_visit_checks_after_fk" FOREIGN KEY ("business_id","after_id") REFERENCES "public"."documents"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_visit_checks" ADD CONSTRAINT "home_visit_checks_repair_fk" FOREIGN KEY ("business_id","repair_job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_visits" ADD CONSTRAINT "home_visits_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_visits" ADD CONSTRAINT "home_visits_landlord_fk" FOREIGN KEY ("business_id","landlord_id") REFERENCES "public"."landlords"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_visits" ADD CONSTRAINT "home_visits_property_fk" FOREIGN KEY ("business_id","property_id") REFERENCES "public"."properties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_visits" ADD CONSTRAINT "home_visits_contractor_fk" FOREIGN KEY ("business_id","contractor_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_visits" ADD CONSTRAINT "home_visits_finished_by_fk" FOREIGN KEY ("business_id","finished_by") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "home_visits_open_key" ON "home_visits" USING btree ("business_id","property_id") WHERE "home_visits"."status" <> 'done';--> statement-breakpoint
CREATE INDEX "home_visits_diary_idx" ON "home_visits" USING btree ("business_id","contractor_party_id","day");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_kind_check" CHECK ("documents"."kind" in ('customer_photo', 'customer_video', 'before', 'after', 'signature', 'invoice_pdf', 'certificate', 'quote_pdf', 'call_recording', 'voice_note_transcript', 'receipt', 'price_photo', 'extra_work_photo', 'extra_work_video', 'profile_photo', 'work_example', 'team_photo', 'visit_photo'));--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'landlords', 'landlord_notes', 'tenancies', 'home_visits', 'home_visit_checks'));