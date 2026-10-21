CREATE TABLE "masked_sessions" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"pool_number" text NOT NULL,
	"customer_party_id" uuid NOT NULL,
	"contractor_party_id" uuid NOT NULL,
	"state" text NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"closed_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "masked_sessions_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "masked_sessions_state_check" CHECK ("masked_sessions"."state" in ('open', 'closed')),
	CONSTRAINT "masked_sessions_closed_reason_check" CHECK ("masked_sessions"."closed_reason" in ('released', 'expired', 'replaced')),
	CONSTRAINT "masked_sessions_pool_number_check" CHECK ("masked_sessions"."pool_number" ~ '^\+[1-9][0-9]{7,14}$'),
	CONSTRAINT "masked_sessions_closed_check" CHECK (("masked_sessions"."state" = 'closed') = ("masked_sessions"."closed_at" is not null) and ("masked_sessions"."closed_at" is null) = ("masked_sessions"."closed_reason" is null)),
	CONSTRAINT "masked_sessions_parties_check" CHECK ("masked_sessions"."customer_party_id" <> "masked_sessions"."contractor_party_id")
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "masked_sessions" ADD CONSTRAINT "masked_sessions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "masked_sessions" ADD CONSTRAINT "masked_sessions_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "masked_sessions" ADD CONSTRAINT "masked_sessions_customer_party_fk" FOREIGN KEY ("business_id","customer_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "masked_sessions" ADD CONSTRAINT "masked_sessions_contractor_party_fk" FOREIGN KEY ("business_id","contractor_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "masked_sessions_open_customer_key" ON "masked_sessions" USING btree ("business_id","pool_number","customer_party_id") WHERE "masked_sessions"."state" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "masked_sessions_open_contractor_key" ON "masked_sessions" USING btree ("business_id","pool_number","contractor_party_id") WHERE "masked_sessions"."state" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "masked_sessions_open_job_key" ON "masked_sessions" USING btree ("business_id","job_id") WHERE "masked_sessions"."state" = 'open';--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config', 'masked_sessions'));