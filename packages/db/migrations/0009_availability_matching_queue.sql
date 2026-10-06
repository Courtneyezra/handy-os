CREATE SCHEMA "queue";
--> statement-breakpoint
CREATE TABLE "availability_exceptions" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"day" date NOT NULL,
	"is_available" boolean NOT NULL,
	"start_time" text,
	"end_time" text,
	"set_by" text NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "availability_exceptions_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "availability_exceptions_day_key" UNIQUE("business_id","party_id","day"),
	CONSTRAINT "availability_exceptions_start_check" CHECK ("availability_exceptions"."start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "availability_exceptions_end_check" CHECK ("availability_exceptions"."end_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "availability_exceptions_window_check" CHECK (("availability_exceptions"."start_time" is null) = ("availability_exceptions"."end_time" is null) and ("availability_exceptions"."start_time" is null or "availability_exceptions"."start_time" < "availability_exceptions"."end_time")),
	CONSTRAINT "availability_exceptions_set_by_check" CHECK ("availability_exceptions"."set_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$')
);
--> statement-breakpoint
CREATE TABLE "availability_patterns" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"day_of_week" integer NOT NULL,
	"start_time" text NOT NULL,
	"end_time" text NOT NULL,
	"is_active" boolean NOT NULL,
	"confirmed_by" text,
	"confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "availability_patterns_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "availability_patterns_day_key" UNIQUE("business_id","party_id","day_of_week"),
	CONSTRAINT "availability_patterns_day_check" CHECK ("availability_patterns"."day_of_week" between 0 and 6),
	CONSTRAINT "availability_patterns_start_check" CHECK ("availability_patterns"."start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "availability_patterns_end_check" CHECK ("availability_patterns"."end_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "availability_patterns_window_check" CHECK ("availability_patterns"."start_time" < "availability_patterns"."end_time"),
	CONSTRAINT "availability_patterns_confirmed_by_check" CHECK ("availability_patterns"."confirmed_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "availability_patterns_confirmed_check" CHECK (("availability_patterns"."confirmed_at" is null) = ("availability_patterns"."confirmed_by" is null))
);
--> statement-breakpoint
CREATE TABLE "blocked_dates" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"day" date NOT NULL,
	"reason" text,
	"blocked_by" text NOT NULL,
	"blocked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lifted_by" text,
	"lifted_at" timestamp with time zone,
	CONSTRAINT "blocked_dates_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "blocked_dates_blocked_by_check" CHECK ("blocked_dates"."blocked_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "blocked_dates_lifted_by_check" CHECK ("blocked_dates"."lifted_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "blocked_dates_lifted_check" CHECK (("blocked_dates"."lifted_at" is null) = ("blocked_dates"."lifted_by" is null))
);
--> statement-breakpoint
CREATE TABLE "contractor_profiles" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"skills" text[] DEFAULT '{}'::text[] NOT NULL,
	"accreditations" text[] DEFAULT '{}'::text[] NOT NULL,
	"base_latitude" double precision,
	"base_longitude" double precision,
	"radius_miles" double precision NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contractor_profiles_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "contractor_profiles_party_key" UNIQUE("business_id","party_id"),
	CONSTRAINT "contractor_profiles_updated_by_check" CHECK ("contractor_profiles"."updated_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "contractor_profiles_radius_check" CHECK ("contractor_profiles"."radius_miles" > 0),
	CONSTRAINT "contractor_profiles_base_check" CHECK (("contractor_profiles"."base_latitude" is null) = ("contractor_profiles"."base_longitude" is null))
);
--> statement-breakpoint
CREATE TABLE "queue"."jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"dedupe_key" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"run_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer NOT NULL,
	"locked_until" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "jobs_dedupe_key" UNIQUE("business_id","dedupe_key"),
	CONSTRAINT "jobs_status_check" CHECK ("queue"."jobs"."status" in ('pending', 'done', 'dead')),
	CONSTRAINT "jobs_attempts_check" CHECK ("queue"."jobs"."attempts" >= 0 and "queue"."jobs"."max_attempts" >= 1)
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "availability_exceptions" ADD CONSTRAINT "availability_exceptions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "availability_exceptions" ADD CONSTRAINT "availability_exceptions_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "availability_patterns" ADD CONSTRAINT "availability_patterns_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "availability_patterns" ADD CONSTRAINT "availability_patterns_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blocked_dates" ADD CONSTRAINT "blocked_dates_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractor_profiles" ADD CONSTRAINT "contractor_profiles_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractor_profiles" ADD CONSTRAINT "contractor_profiles_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "queue"."jobs" ADD CONSTRAINT "jobs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "blocked_dates_live_key" ON "blocked_dates" USING btree ("business_id","day") WHERE "blocked_dates"."lifted_at" is null;--> statement-breakpoint
CREATE INDEX "jobs_due_idx" ON "queue"."jobs" USING btree ("run_at") WHERE "queue"."jobs"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "offers_open_key" ON "offers" USING btree ("business_id","job_id") WHERE "offers"."response" is null;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'consents', 'documents', 'conversations', 'turns', 'sender_identities', 'calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements'));