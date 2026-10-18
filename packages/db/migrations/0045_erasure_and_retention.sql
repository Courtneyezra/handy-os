CREATE TABLE "erasure_requests" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"requested_by" text NOT NULL,
	"verified_by" text NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"summary" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "erasure_requests_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "erasure_requests_verified_by_check" CHECK ("erasure_requests"."verified_by" in ('same_number', 'call_back', 'written')),
	CONSTRAINT "erasure_requests_requested_by_check" CHECK ("erasure_requests"."requested_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "erasure_requests_completed_check" CHECK (("erasure_requests"."completed_at" is null) = ("erasure_requests"."summary" is null))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "party_identifiers" DROP CONSTRAINT "party_identifiers_phone_check";--> statement-breakpoint
ALTER TABLE "party_identifiers" DROP CONSTRAINT "party_identifiers_email_check";--> statement-breakpoint
ALTER TABLE "bridge_calls" ADD COLUMN "redacted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "case_files" ADD COLUMN "redacted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "erased_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "parties" ADD COLUMN "erased_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "party_identifiers" ADD COLUMN "erased_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "redacted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "redacted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "erasure_requests" ADD CONSTRAINT "erasure_requests_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "erasure_requests" ADD CONSTRAINT "erasure_requests_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "erasure_requests_party_idx" ON "erasure_requests" USING btree ("business_id","party_id");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests'));--> statement-breakpoint
ALTER TABLE "party_identifiers" ADD CONSTRAINT "party_identifiers_erased_check" CHECK (("party_identifiers"."erased_at" is null) = ("party_identifiers"."value" not like 'erased:%'));--> statement-breakpoint
ALTER TABLE "party_identifiers" ADD CONSTRAINT "party_identifiers_phone_check" CHECK ("party_identifiers"."kind" <> 'phone_e164' or "party_identifiers"."erased_at" is not null or "party_identifiers"."value" ~ '^\+[1-9][0-9]{7,14}$');--> statement-breakpoint
ALTER TABLE "party_identifiers" ADD CONSTRAINT "party_identifiers_email_check" CHECK ("party_identifiers"."kind" <> 'email' or "party_identifiers"."erased_at" is not null or ("party_identifiers"."value" = lower("party_identifiers"."value") and "party_identifiers"."value" ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'));