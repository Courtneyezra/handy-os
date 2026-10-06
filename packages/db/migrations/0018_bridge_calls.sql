CREATE TABLE "bridge_calls" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid,
	"conversation_id" uuid,
	"customer_party_id" uuid,
	"contractor_party_id" uuid,
	"direction" text NOT NULL,
	"status" text NOT NULL,
	"parent_call_sid" text,
	"customer_call_sid" text,
	"whisper" text NOT NULL,
	"recording" text,
	"recording_document_id" uuid,
	"transcript_document_id" uuid,
	"call_id" uuid,
	"turn_id" uuid,
	"missed_text_turn_id" uuid,
	"assignee_tried" boolean DEFAULT false NOT NULL,
	"business_tried" boolean DEFAULT false NOT NULL,
	"duration_seconds" integer,
	"run_id" text,
	"error" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bridge_calls_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "bridge_calls_direction_check" CHECK ("bridge_calls"."direction" in ('inbound', 'outbound')),
	CONSTRAINT "bridge_calls_status_check" CHECK ("bridge_calls"."status" in ('ringing_assignee', 'ringing_business', 'connecting', 'connected', 'completed', 'assignee_missed', 'customer_missed', 'missed', 'refused', 'failed')),
	CONSTRAINT "bridge_calls_recording_check" CHECK ("bridge_calls"."recording" in ('pending', 'recorded', 'transcribed', 'untranscribed')),
	CONSTRAINT "bridge_calls_duration_check" CHECK ("bridge_calls"."duration_seconds" is null or "bridge_calls"."duration_seconds" >= 0)
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "bridge_calls" ADD CONSTRAINT "bridge_calls_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridge_calls" ADD CONSTRAINT "bridge_calls_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridge_calls" ADD CONSTRAINT "bridge_calls_conversation_fk" FOREIGN KEY ("business_id","conversation_id") REFERENCES "public"."conversations"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridge_calls" ADD CONSTRAINT "bridge_calls_customer_party_fk" FOREIGN KEY ("business_id","customer_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridge_calls" ADD CONSTRAINT "bridge_calls_contractor_party_fk" FOREIGN KEY ("business_id","contractor_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridge_calls" ADD CONSTRAINT "bridge_calls_recording_document_fk" FOREIGN KEY ("business_id","recording_document_id") REFERENCES "public"."documents"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridge_calls" ADD CONSTRAINT "bridge_calls_transcript_document_fk" FOREIGN KEY ("business_id","transcript_document_id") REFERENCES "public"."documents"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridge_calls" ADD CONSTRAINT "bridge_calls_call_fk" FOREIGN KEY ("business_id","call_id") REFERENCES "public"."calls"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridge_calls" ADD CONSTRAINT "bridge_calls_turn_fk" FOREIGN KEY ("business_id","turn_id") REFERENCES "public"."turns"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridge_calls" ADD CONSTRAINT "bridge_calls_missed_text_turn_fk" FOREIGN KEY ("business_id","missed_text_turn_id") REFERENCES "public"."turns"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bridge_calls_parent_sid_key" ON "bridge_calls" USING btree ("business_id","parent_call_sid") WHERE "bridge_calls"."parent_call_sid" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "bridge_calls_run_key" ON "bridge_calls" USING btree ("business_id","run_id") WHERE "bridge_calls"."run_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "bridge_calls_open_contractor_key" ON "bridge_calls" USING btree ("business_id","contractor_party_id") WHERE "bridge_calls"."status" in ('ringing_assignee', 'ringing_business', 'connecting', 'connected');--> statement-breakpoint
CREATE INDEX "bridge_calls_customer_idx" ON "bridge_calls" USING btree ("business_id","customer_party_id");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts'));