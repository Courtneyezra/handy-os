CREATE TABLE "extra_work" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"quote_version_id" uuid NOT NULL,
	"status" text NOT NULL,
	"line_key" text NOT NULL,
	"minutes" integer NOT NULL,
	"booked_minutes" integer NOT NULL,
	"task_id" uuid,
	"accepted_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "extra_work_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "extra_work_status_check" CHECK ("extra_work"."status" in ('proposed', 'held', 'accepted', 'declined')),
	CONSTRAINT "extra_work_minutes_check" CHECK ("extra_work"."minutes" > 0 and "extra_work"."booked_minutes" > 0),
	CONSTRAINT "extra_work_accepted_check" CHECK (("extra_work"."status" = 'accepted') = ("extra_work"."accepted_by" is not null and "extra_work"."task_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "job_completions" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"verdict" text,
	"reason" text,
	"signature_document_id" uuid,
	"nothing_to_report" boolean DEFAULT false NOT NULL,
	"snags" text,
	"extras" text,
	"access_notes" text,
	"completed_by" text NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_completions_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "job_completions_job_key" UNIQUE("business_id","job_id"),
	CONSTRAINT "job_completions_verdict_check" CHECK ("job_completions"."verdict" in ('happy', 'not_happy')),
	CONSTRAINT "job_completions_completed_by_check" CHECK ("job_completions"."completed_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "job_completions_sign_off_check" CHECK ("job_completions"."signature_document_id" is not null or "job_completions"."verdict" is not null),
	CONSTRAINT "job_completions_reason_check" CHECK ("job_completions"."verdict" is distinct from 'not_happy' or ("job_completions"."reason" is not null and length(btrim("job_completions"."reason")) > 0)),
	CONSTRAINT "job_completions_leftover_check" CHECK ("job_completions"."nothing_to_report" or ("job_completions"."snags" is not null and length(btrim("job_completions"."snags")) > 0) or ("job_completions"."extras" is not null and length(btrim("job_completions"."extras")) > 0) or ("job_completions"."access_notes" is not null and length(btrim("job_completions"."access_notes")) > 0))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "quote_versions" DROP CONSTRAINT "quote_versions_status_check";--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "task_id" uuid;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "progress_step" text;--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_quote_version_fk" FOREIGN KEY ("business_id","quote_version_id") REFERENCES "public"."quote_versions"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_task_fk" FOREIGN KEY ("business_id","task_id") REFERENCES "public"."tasks"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_accepted_by_fk" FOREIGN KEY ("business_id","accepted_by") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_completions" ADD CONSTRAINT "job_completions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_completions" ADD CONSTRAINT "job_completions_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_completions" ADD CONSTRAINT "job_completions_signature_fk" FOREIGN KEY ("business_id","signature_document_id") REFERENCES "public"."documents"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "extra_work_open_key" ON "extra_work" USING btree ("business_id","job_id") WHERE "extra_work"."status" in ('proposed', 'held');--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_task_fk" FOREIGN KEY ("business_id","task_id") REFERENCES "public"."tasks"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "quote_versions_offered_key" ON "quote_versions" USING btree ("business_id","quote_id") WHERE "quote_versions"."status" = 'offered';--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work'));--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_progress_step_check" CHECK ("jobs"."progress_step" in ('on_my_way', 'arrived', 'complete'));--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_offered_check" CHECK ("quote_versions"."status" <> 'offered' or ("quote_versions"."envelope_check" = 'inside' and "quote_versions"."approved_by" is not null));--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_status_check" CHECK ("quote_versions"."status" in ('draft', 'offered', 'approved', 'held', 'declined', 'superseded'));