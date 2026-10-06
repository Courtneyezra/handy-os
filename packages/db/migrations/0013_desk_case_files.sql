CREATE TABLE "case_files" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"job_id" uuid,
	"stage" text NOT NULL,
	"is_open" boolean DEFAULT true NOT NULL,
	"record" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"retention_class" text DEFAULT 'conversation' NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "case_files_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "case_files_retention_class_check" CHECK ("case_files"."retention_class" in ('financial_record', 'job_record', 'conversation', 'call_recording', 'transient')),
	CONSTRAINT "case_files_revision_check" CHECK ("case_files"."revision" >= 1)
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "lines" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "case_files" ADD CONSTRAINT "case_files_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_files" ADD CONSTRAINT "case_files_conversation_fk" FOREIGN KEY ("business_id","conversation_id") REFERENCES "public"."conversations"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_files" ADD CONSTRAINT "case_files_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_files" ADD CONSTRAINT "case_files_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "case_files_open_party_key" ON "case_files" USING btree ("business_id","party_id") WHERE "case_files"."is_open";--> statement-breakpoint
CREATE INDEX "case_files_conversation_idx" ON "case_files" USING btree ("business_id","conversation_id");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'sender_identities', 'calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials'));