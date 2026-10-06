CREATE TABLE "calls" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"provider_call_id" text NOT NULL,
	"direction" text NOT NULL,
	"status" text NOT NULL,
	"party_id" uuid,
	"conversation_id" uuid,
	"turn_id" uuid,
	"duration_seconds" integer,
	"recording_document_id" uuid,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calls_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "calls_provider_call_key" UNIQUE("business_id","provider_call_id"),
	CONSTRAINT "calls_direction_check" CHECK ("calls"."direction" in ('inbound', 'outbound')),
	CONSTRAINT "calls_status_check" CHECK ("calls"."status" in ('queued', 'ringing', 'in_progress', 'completed', 'busy', 'no_answer', 'failed', 'canceled')),
	CONSTRAINT "calls_duration_check" CHECK ("calls"."duration_seconds" is null or "calls"."duration_seconds" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sender_identities" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"address" text NOT NULL,
	"label" text NOT NULL,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sender_identities_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "sender_identities_channel_check" CHECK ("sender_identities"."channel" in ('whatsapp', 'sms', 'call', 'email')),
	CONSTRAINT "sender_identities_address_check" CHECK (case when "sender_identities"."channel" = 'email' then ("sender_identities"."address" = lower("sender_identities"."address") and "sender_identities"."address" ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$') else "sender_identities"."address" ~ '^\+[1-9][0-9]{7,14}$' end)
);
--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "documents_kind_check";--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "party_identifier_id" uuid;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "status" text NOT NULL;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "subject" text;--> statement-breakpoint
ALTER TABLE "calls" ADD CONSTRAINT "calls_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calls" ADD CONSTRAINT "calls_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calls" ADD CONSTRAINT "calls_conversation_fk" FOREIGN KEY ("business_id","conversation_id") REFERENCES "public"."conversations"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calls" ADD CONSTRAINT "calls_turn_fk" FOREIGN KEY ("business_id","turn_id") REFERENCES "public"."turns"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calls" ADD CONSTRAINT "calls_recording_document_fk" FOREIGN KEY ("business_id","recording_document_id") REFERENCES "public"."documents"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sender_identities" ADD CONSTRAINT "sender_identities_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sender_identities_live_key" ON "sender_identities" USING btree ("business_id","channel") WHERE "sender_identities"."retired_at" is null;--> statement-breakpoint
ALTER TABLE "turns" ADD CONSTRAINT "turns_party_identifier_fk" FOREIGN KEY ("business_id","party_identifier_id") REFERENCES "public"."party_identifiers"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "turns_party_identifier_idx" ON "turns" USING btree ("business_id","party_identifier_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "turns_delivery_key" ON "turns" USING btree ("business_id","channel","delivery_id") WHERE "turns"."delivery_id" is not null;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_kind_check" CHECK ("documents"."kind" in ('customer_photo', 'customer_video', 'before', 'after', 'signature', 'invoice_pdf', 'certificate', 'quote_pdf', 'call_recording', 'voice_note_transcript'));--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'settings', 'consents', 'documents', 'conversations', 'turns', 'sender_identities', 'calls'));--> statement-breakpoint
ALTER TABLE "party_identifiers" ADD CONSTRAINT "party_identifiers_phone_check" CHECK ("party_identifiers"."kind" <> 'phone_e164' or "party_identifiers"."value" ~ '^\+[1-9][0-9]{7,14}$');--> statement-breakpoint
ALTER TABLE "party_identifiers" ADD CONSTRAINT "party_identifiers_email_check" CHECK ("party_identifiers"."kind" <> 'email' or ("party_identifiers"."value" = lower("party_identifiers"."value") and "party_identifiers"."value" ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'));--> statement-breakpoint
ALTER TABLE "party_identifiers" ADD CONSTRAINT "party_identifiers_proven_check" CHECK (("party_identifiers"."proven_on" is null) = ("party_identifiers"."proven_at" is null));--> statement-breakpoint
ALTER TABLE "turns" ADD CONSTRAINT "turns_status_check" CHECK ("turns"."status" in ('received', 'pending', 'sent', 'delivered', 'failed'));--> statement-breakpoint
ALTER TABLE "turns" ADD CONSTRAINT "turns_status_direction_check" CHECK (("turns"."status" = 'received') = ("turns"."direction" = 'inbound'));