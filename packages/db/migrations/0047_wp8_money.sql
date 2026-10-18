CREATE TABLE "cis_statements" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"tax_month_starts_on" date NOT NULL,
	"tax_month_ends_on" date NOT NULL,
	"due_on" date NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"gross_pence" integer NOT NULL,
	"materials_pence" integer NOT NULL,
	"deducted_pence" integer NOT NULL,
	"payable_pence" integer NOT NULL,
	"payments" integer NOT NULL,
	"document" jsonb NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cis_statements_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "cis_statements_month_key" UNIQUE("business_id","party_id","tax_month_starts_on"),
	CONSTRAINT "cis_statements_amounts_check" CHECK ("cis_statements"."gross_pence" >= 0 and "cis_statements"."materials_pence" >= 0 and "cis_statements"."deducted_pence" >= 0 and "cis_statements"."payable_pence" >= 0 and "cis_statements"."payments" >= 0),
	CONSTRAINT "cis_statements_payable_check" CHECK ("cis_statements"."payable_pence" = "cis_statements"."gross_pence" - "cis_statements"."deducted_pence"),
	CONSTRAINT "cis_statements_due_check" CHECK ("cis_statements"."due_on" = "cis_statements"."tax_month_ends_on" + 14),
	CONSTRAINT "cis_statements_issued_check" CHECK ("cis_statements"."issued_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "cis_verifications" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"utr" text NOT NULL,
	"cis_status" text NOT NULL,
	"rate_bps" integer NOT NULL,
	"verification_reference" text NOT NULL,
	"verified_on" date NOT NULL,
	"source" text NOT NULL,
	"recorded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cis_verifications_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "cis_verifications_status_check" CHECK ("cis_verifications"."cis_status" in ('unverified', 'registered_net', 'registered_gross')),
	CONSTRAINT "cis_verifications_source_check" CHECK ("cis_verifications"."source" in ('hmrc_online', 'hmrc_phone', 'recorded')),
	CONSTRAINT "cis_verifications_recorded_by_check" CHECK ("cis_verifications"."recorded_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "cis_verifications_utr_check" CHECK ("cis_verifications"."utr" ~ '^[0-9]{10}$'),
	CONSTRAINT "cis_verifications_reference_check" CHECK (length("cis_verifications"."verification_reference") > 0),
	CONSTRAINT "cis_verifications_rate_check" CHECK (("cis_verifications"."cis_status" = 'unverified' and "cis_verifications"."rate_bps" = 3000) or ("cis_verifications"."cis_status" = 'registered_net' and "cis_verifications"."rate_bps" = 2000) or ("cis_verifications"."cis_status" = 'registered_gross' and "cis_verifications"."rate_bps" = 0))
);
--> statement-breakpoint
CREATE TABLE "payout_recipients" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"recipient_reference" text NOT NULL,
	"set_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "payout_recipients_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "payout_recipients_provider_check" CHECK ("payout_recipients"."provider" in ('revolut', 'wise', 'modulr')),
	CONSTRAINT "payout_recipients_set_by_check" CHECK ("payout_recipients"."set_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "payout_recipients_reference_check" CHECK (length("payout_recipients"."recipient_reference") > 0)
);
--> statement-breakpoint
CREATE TABLE "payout_runs" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"week_ending_on" date NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text DEFAULT 'running' NOT NULL,
	"payouts_sent" integer DEFAULT 0 NOT NULL,
	"payouts_failed" integer DEFAULT 0 NOT NULL,
	"sent_pence" integer DEFAULT 0 NOT NULL,
	"posted_pence" integer DEFAULT 0 NOT NULL,
	"started_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payout_runs_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "payout_runs_week_key" UNIQUE("business_id","week_ending_on"),
	CONSTRAINT "payout_runs_provider_check" CHECK ("payout_runs"."provider" in ('revolut', 'wise', 'modulr')),
	CONSTRAINT "payout_runs_status_check" CHECK ("payout_runs"."status" in ('running', 'reconciled', 'unreconciled')),
	CONSTRAINT "payout_runs_started_by_check" CHECK ("payout_runs"."started_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "payout_runs_counts_check" CHECK ("payout_runs"."payouts_sent" >= 0 and "payout_runs"."payouts_failed" >= 0 and "payout_runs"."sent_pence" >= 0 and "payout_runs"."posted_pence" >= 0),
	CONSTRAINT "payout_runs_finished_check" CHECK (("payout_runs"."status" = 'running') = ("payout_runs"."finished_at" is null))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "exceptions" DROP CONSTRAINT "exceptions_kind_check";--> statement-breakpoint
ALTER TABLE "payouts" DROP CONSTRAINT "payouts_status_check";--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN "send_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN "last_failure" text;--> statement-breakpoint
ALTER TABLE "cis_statements" ADD CONSTRAINT "cis_statements_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cis_statements" ADD CONSTRAINT "cis_statements_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cis_verifications" ADD CONSTRAINT "cis_verifications_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cis_verifications" ADD CONSTRAINT "cis_verifications_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_recipients" ADD CONSTRAINT "payout_recipients_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_recipients" ADD CONSTRAINT "payout_recipients_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_runs" ADD CONSTRAINT "payout_runs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cis_verifications_party_idx" ON "cis_verifications" USING btree ("business_id","party_id","verified_on");--> statement-breakpoint
CREATE UNIQUE INDEX "payout_recipients_live_key" ON "payout_recipients" USING btree ("business_id","party_id","provider") WHERE "payout_recipients"."ended_at" is null;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_run_fk" FOREIGN KEY ("business_id","run_id") REFERENCES "public"."payout_runs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests'));--> statement-breakpoint
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_kind_check" CHECK ("exceptions"."kind" in ('unassigned', 'outside_guardrails', 'complaint', 'refund', 'unallocated_payment', 'paid_without_date', 'receipt_to_check', 'message_unsent', 'call_to_reconcile', 'below_paid', 'payout_failed', 'held'));--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_run_check" CHECK (("payouts"."status" not in ('sending', 'failed') or "payouts"."run_id" is not null) and "payouts"."send_attempts" >= 0 and ("payouts"."status" = 'failed') = ("payouts"."last_failure" is not null));--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_status_check" CHECK ("payouts"."status" in ('due', 'sending', 'paid', 'failed'));