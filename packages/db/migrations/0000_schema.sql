CREATE TABLE "assignments" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"contractor_party_id" uuid NOT NULL,
	"offer_id" uuid,
	"role" text NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	"released_reason" text,
	CONSTRAINT "assignments_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "assignments_role_check" CHECK ("assignments"."role" in ('lead', 'specialist')),
	CONSTRAINT "assignments_released_check" CHECK (("assignments"."released_at" is null) = ("assignments"."released_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "businesses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"trading_name" text NOT NULL,
	"legal_entity" text,
	"vat_registered" boolean DEFAULT false NOT NULL,
	"vat_number" text,
	"brand" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"region" text,
	"default_currency" text DEFAULT 'GBP' NOT NULL,
	"is_test" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "businesses_slug_key" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "consents" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_identifier_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"scope" text NOT NULL,
	"channel" text,
	"recorded_from_turn_id" uuid,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lifted_by" text,
	"lifted_at" timestamp with time zone,
	CONSTRAINT "consents_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "consents_kind_check" CHECK ("consents"."kind" in ('opt_out', 'consent')),
	CONSTRAINT "consents_scope_check" CHECK ("consents"."scope" in ('marketing', 'all')),
	CONSTRAINT "consents_channel_check" CHECK ("consents"."channel" in ('whatsapp', 'sms', 'email', 'form', 'call')),
	CONSTRAINT "consents_lifted_by_check" CHECK ("consents"."lifted_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "consents_lifted_check" CHECK (("consents"."lifted_at" is null) = ("consents"."lifted_by" is null))
);
--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"job_id" uuid,
	"channel_state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"control" text DEFAULT 'desk' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversations_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "conversations_control_check" CHECK ("conversations"."control" in ('desk', 'human'))
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"storage_key" text NOT NULL,
	"durability" text NOT NULL,
	"content_hash" text,
	"described_by_run_id" text,
	"retention_class" text NOT NULL,
	"job_id" uuid,
	"party_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documents_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "documents_storage_key" UNIQUE("business_id","storage_key"),
	CONSTRAINT "documents_kind_check" CHECK ("documents"."kind" in ('customer_photo', 'before', 'after', 'signature', 'invoice_pdf', 'certificate', 'quote_pdf', 'call_recording', 'voice_note_transcript')),
	CONSTRAINT "documents_durability_check" CHECK ("documents"."durability" in ('stored', 'local_only')),
	CONSTRAINT "documents_retention_class_check" CHECK ("documents"."retention_class" in ('financial_record', 'job_record', 'conversation', 'call_recording', 'transient'))
);
--> statement-breakpoint
CREATE TABLE "event_outbox" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"topic" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_outbox_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "event_outbox_event_topic_key" UNIQUE("business_id","event_id","topic"),
	CONSTRAINT "event_outbox_status_check" CHECK ("event_outbox"."status" in ('pending', 'delivered', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "events_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"type" text NOT NULL,
	"schema_version" integer NOT NULL,
	"actor" text NOT NULL,
	"subject_table" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"job_id" uuid,
	"party_id" uuid,
	"channel" text,
	"run_id" text,
	"payload" jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"txid" bigint DEFAULT txid_current() NOT NULL,
	CONSTRAINT "events_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "events_idempotency_key" UNIQUE("business_id","idempotency_key"),
	CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'settings', 'consents', 'documents', 'conversations', 'turns')),
	CONSTRAINT "events_channel_check" CHECK ("events"."channel" in ('whatsapp', 'sms', 'email', 'form', 'call')),
	CONSTRAINT "events_actor_check" CHECK ("events"."actor" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$')
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"objective_id" uuid NOT NULL,
	"property_id" uuid,
	"customer_party_id" uuid NOT NULL,
	"scope" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"scope_version" integer DEFAULT 1 NOT NULL,
	"stage" text DEFAULT 'enquiry' NOT NULL,
	"complexity" text,
	"regulated_flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"keep_an_eye" boolean DEFAULT false NOT NULL,
	"escalated_to_operator_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jobs_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "jobs_stage_check" CHECK ("jobs"."stage" in ('enquiry', 'scoping', 'quoted', 'accepted', 'scheduled', 'in_progress', 'verifying', 'done', 'closed', 'cancelled')),
	CONSTRAINT "jobs_complexity_check" CHECK ("jobs"."complexity" in ('solo_light', 'solo_materials', 'multi_loose', 'multi_managed'))
);
--> statement-breakpoint
CREATE TABLE "memberships" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"org_party_id" uuid NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memberships_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "memberships_member_key" UNIQUE("business_id","party_id","org_party_id","role"),
	CONSTRAINT "memberships_role_check" CHECK ("memberships"."role" in ('owner', 'staff', 'tenant', 'landlord_agent'))
);
--> statement-breakpoint
CREATE TABLE "objectives" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"title" text NOT NULL,
	"requested_by_party_id" uuid NOT NULL,
	"property_id" uuid,
	"deadline" date,
	"budget_pence" integer,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "objectives_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "objectives_status_check" CHECK ("objectives"."status" in ('open', 'in_progress', 'done', 'cancelled')),
	CONSTRAINT "objectives_budget_check" CHECK ("objectives"."budget_pence" is null or "objectives"."budget_pence" >= 0)
);
--> statement-breakpoint
CREATE TABLE "offers" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"contractor_party_id" uuid NOT NULL,
	"rank" integer NOT NULL,
	"reasons" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"offered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"response" text,
	"responded_at" timestamp with time zone,
	"next_offer_id" uuid,
	CONSTRAINT "offers_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "offers_rank_key" UNIQUE("business_id","job_id","rank"),
	CONSTRAINT "offers_response_check" CHECK ("offers"."response" in ('accepted', 'declined', 'timed_out')),
	CONSTRAINT "offers_rank_check" CHECK ("offers"."rank" >= 1),
	CONSTRAINT "offers_expiry_check" CHECK ("offers"."expires_at" > "offers"."offered_at"),
	CONSTRAINT "offers_responded_check" CHECK (("offers"."response" is null) = ("offers"."responded_at" is null))
);
--> statement-breakpoint
CREATE TABLE "parties" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"display_name" text NOT NULL,
	"merged_into_party_id" uuid,
	"created_from" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "parties_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "parties_kind_check" CHECK ("parties"."kind" in ('person', 'org')),
	CONSTRAINT "parties_created_from_check" CHECK ("parties"."created_from" in ('web_form', 'call', 'whatsapp', 'sms', 'email', 'import', 'staff', 'seed'))
);
--> statement-breakpoint
CREATE TABLE "party_identifiers" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"value" text NOT NULL,
	"proven_on" text,
	"proven_at" timestamp with time zone,
	"source" text NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "party_identifiers_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "party_identifiers_value_key" UNIQUE("business_id","kind","value"),
	CONSTRAINT "party_identifiers_kind_check" CHECK ("party_identifiers"."kind" in ('phone_e164', 'email', 'whatsapp_id', 'google_sub')),
	CONSTRAINT "party_identifiers_proven_on_check" CHECK ("party_identifiers"."proven_on" in ('whatsapp', 'sms', 'email', 'form', 'call'))
);
--> statement-breakpoint
CREATE TABLE "properties" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"address" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"postcode" text,
	"place_id" text,
	"dedupe_key" text NOT NULL,
	"latitude" double precision,
	"longitude" double precision,
	"access_notes" text,
	"parking_notes" text,
	"property_type" text,
	"owner_party_id" uuid,
	"managing_party_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "properties_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "properties_dedupe_key" UNIQUE("business_id","dedupe_key")
);
--> statement-breakpoint
CREATE TABLE "role_assignments" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"role" text NOT NULL,
	"scopes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"granted_by" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_by" text,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "role_assignments_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "role_assignments_role_check" CHECK ("role_assignments"."role" in ('owner', 'admin', 'operator', 'contractor', 'customer', 'landlord', 'tenant')),
	CONSTRAINT "role_assignments_granted_by_check" CHECK ("role_assignments"."granted_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "role_assignments_revoked_by_check" CHECK ("role_assignments"."revoked_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "role_assignments_revoked_check" CHECK (("role_assignments"."revoked_at" is null) = ("role_assignments"."revoked_by" is null))
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"key" text NOT NULL,
	"kind" text DEFAULT 'value' NOT NULL,
	"value" jsonb NOT NULL,
	"changed_by" text NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settings_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "settings_key" UNIQUE("business_id","key"),
	CONSTRAINT "settings_kind_check" CHECK ("settings"."kind" in ('value', 'switch')),
	CONSTRAINT "settings_changed_by_check" CHECK ("settings"."changed_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$')
);
--> statement-breakpoint
CREATE TABLE "task_dependencies" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"depends_on_task_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_dependencies_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "task_dependencies_pair_key" UNIQUE("business_id","task_id","depends_on_task_id"),
	CONSTRAINT "task_dependencies_not_self_check" CHECK ("task_dependencies"."task_id" <> "task_dependencies"."depends_on_task_id")
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"title" text NOT NULL,
	"trade" text,
	"required_skills" text[] DEFAULT '{}'::text[] NOT NULL,
	"required_accreditations" text[] DEFAULT '{}'::text[] NOT NULL,
	"assignee_party_id" uuid,
	"capability" text,
	"estimated_minutes" integer,
	"verified_minutes" integer,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tasks_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "tasks_capability_check" CHECK ("tasks"."capability" in ('ai_agent', 'human', 'software')),
	CONSTRAINT "tasks_status_check" CHECK ("tasks"."status" in ('pending', 'blocked', 'in_progress', 'done', 'verified', 'cancelled')),
	CONSTRAINT "tasks_minutes_check" CHECK (("tasks"."estimated_minutes" is null or "tasks"."estimated_minutes" >= 0) and ("tasks"."verified_minutes" is null or "tasks"."verified_minutes" >= 0))
);
--> statement-breakpoint
CREATE TABLE "turns" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"channel" text NOT NULL,
	"body" text NOT NULL,
	"media" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"approver" text,
	"run_id" text,
	"template_id" text,
	"delivery_id" text,
	"retention_class" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "turns_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "turns_direction_check" CHECK ("turns"."direction" in ('inbound', 'outbound')),
	CONSTRAINT "turns_channel_check" CHECK ("turns"."channel" in ('whatsapp', 'sms', 'email', 'form', 'call')),
	CONSTRAINT "turns_retention_class_check" CHECK ("turns"."retention_class" in ('financial_record', 'job_record', 'conversation', 'call_recording', 'transient')),
	CONSTRAINT "turns_approver_check" CHECK ("turns"."approver" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "turns_outbound_approver_check" CHECK ("turns"."direction" = 'inbound' or "turns"."approver" is not null)
);
--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_contractor_party_fk" FOREIGN KEY ("business_id","contractor_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_offer_fk" FOREIGN KEY ("business_id","offer_id") REFERENCES "public"."offers"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consents" ADD CONSTRAINT "consents_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consents" ADD CONSTRAINT "consents_party_identifier_fk" FOREIGN KEY ("business_id","party_identifier_id") REFERENCES "public"."party_identifiers"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consents" ADD CONSTRAINT "consents_turn_fk" FOREIGN KEY ("business_id","recorded_from_turn_id") REFERENCES "public"."turns"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_outbox" ADD CONSTRAINT "event_outbox_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_outbox" ADD CONSTRAINT "event_outbox_event_fk" FOREIGN KEY ("business_id","event_id") REFERENCES "public"."events"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_objective_fk" FOREIGN KEY ("business_id","objective_id") REFERENCES "public"."objectives"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_property_fk" FOREIGN KEY ("business_id","property_id") REFERENCES "public"."properties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_customer_party_fk" FOREIGN KEY ("business_id","customer_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_org_party_fk" FOREIGN KEY ("business_id","org_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "objectives" ADD CONSTRAINT "objectives_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "objectives" ADD CONSTRAINT "objectives_requested_by_fk" FOREIGN KEY ("business_id","requested_by_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "objectives" ADD CONSTRAINT "objectives_property_fk" FOREIGN KEY ("business_id","property_id") REFERENCES "public"."properties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_contractor_party_fk" FOREIGN KEY ("business_id","contractor_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_next_offer_fk" FOREIGN KEY ("business_id","next_offer_id") REFERENCES "public"."offers"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parties" ADD CONSTRAINT "parties_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parties" ADD CONSTRAINT "parties_merged_into_fk" FOREIGN KEY ("business_id","merged_into_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "party_identifiers" ADD CONSTRAINT "party_identifiers_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "party_identifiers" ADD CONSTRAINT "party_identifiers_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_owner_party_fk" FOREIGN KEY ("business_id","owner_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_managing_party_fk" FOREIGN KEY ("business_id","managing_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_task_fk" FOREIGN KEY ("business_id","task_id") REFERENCES "public"."tasks"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_depends_on_fk" FOREIGN KEY ("business_id","depends_on_task_id") REFERENCES "public"."tasks"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assignee_party_fk" FOREIGN KEY ("business_id","assignee_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turns" ADD CONSTRAINT "turns_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turns" ADD CONSTRAINT "turns_conversation_fk" FOREIGN KEY ("business_id","conversation_id") REFERENCES "public"."conversations"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "assignments_live_lead_key" ON "assignments" USING btree ("business_id","job_id") WHERE "assignments"."role" = 'lead' and "assignments"."released_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "consents_live_key" ON "consents" USING btree ("business_id","party_identifier_id","kind","scope") WHERE "consents"."lifted_at" is null;--> statement-breakpoint
CREATE INDEX "conversations_party_idx" ON "conversations" USING btree ("business_id","party_id");--> statement-breakpoint
CREATE INDEX "event_outbox_pending_idx" ON "event_outbox" USING btree ("status","available_at") WHERE "event_outbox"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "events_subject_idx" ON "events" USING btree ("business_id","subject_table","subject_id");--> statement-breakpoint
CREATE INDEX "events_job_idx" ON "events" USING btree ("business_id","job_id");--> statement-breakpoint
CREATE INDEX "events_type_idx" ON "events" USING btree ("business_id","type","occurred_at");--> statement-breakpoint
CREATE INDEX "jobs_property_idx" ON "jobs" USING btree ("business_id","property_id");--> statement-breakpoint
CREATE INDEX "jobs_customer_idx" ON "jobs" USING btree ("business_id","customer_party_id");--> statement-breakpoint
CREATE UNIQUE INDEX "role_assignments_live_key" ON "role_assignments" USING btree ("business_id","party_id","role") WHERE "role_assignments"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "tasks_job_idx" ON "tasks" USING btree ("business_id","job_id");--> statement-breakpoint
CREATE INDEX "turns_conversation_idx" ON "turns" USING btree ("business_id","conversation_id","occurred_at");