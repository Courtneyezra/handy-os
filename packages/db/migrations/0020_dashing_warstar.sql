CREATE TABLE "exceptions" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"urgency" integer NOT NULL,
	"context" jsonb NOT NULL,
	"public_key" text NOT NULL,
	"raised_at" timestamp with time zone NOT NULL,
	"raised_by" text NOT NULL,
	"assignee" text DEFAULT 'desk' NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" text,
	"resolution" text,
	CONSTRAINT "exceptions_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "exceptions_kind_check" CHECK ("exceptions"."kind" in ('unassigned', 'outside_guardrails', 'complaint', 'refund', 'unallocated_payment', 'paid_without_date', 'receipt_to_check', 'message_unsent', 'call_to_reconcile', 'held')),
	CONSTRAINT "exceptions_assignee_check" CHECK ("exceptions"."assignee" in ('desk', 'founder')),
	CONSTRAINT "exceptions_resolution_check" CHECK ("exceptions"."resolution" in ('assigned', 'approved', 'declined', 'refunded', 'checked', 'sent', 'reconciled', 'cleared')),
	CONSTRAINT "exceptions_reason_check" CHECK ("exceptions"."reason" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "exceptions_urgency_check" CHECK ("exceptions"."urgency" between 0 and 100),
	CONSTRAINT "exceptions_public_key_check" CHECK (length("exceptions"."public_key") > 0),
	CONSTRAINT "exceptions_raised_by_check" CHECK ("exceptions"."raised_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "exceptions_resolved_by_check" CHECK ("exceptions"."resolved_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "exceptions_resolved_check" CHECK (("exceptions"."resolved_at" is null) = ("exceptions"."resolved_by" is null) and ("exceptions"."resolved_at" is null) = ("exceptions"."resolution" is null))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "exceptions_open_key" ON "exceptions" USING btree ("business_id","public_key") WHERE "exceptions"."resolved_at" is null;--> statement-breakpoint
CREATE INDEX "exceptions_open_idx" ON "exceptions" USING btree ("business_id","urgency","raised_at") WHERE "exceptions"."resolved_at" is null;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts'));