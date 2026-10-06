CREATE TABLE "login_identities" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"subject" text,
	"invited_by" text NOT NULL,
	"invited_at" timestamp with time zone DEFAULT now() NOT NULL,
	"invite_expires_at" timestamp with time zone,
	"linked_at" timestamp with time zone,
	"revoked_by" text,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "login_identities_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "login_identities_provider_check" CHECK ("login_identities"."provider" in ('clerk')),
	CONSTRAINT "login_identities_invited_by_check" CHECK ("login_identities"."invited_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "login_identities_revoked_by_check" CHECK ("login_identities"."revoked_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "login_identities_linked_check" CHECK (("login_identities"."subject" is null) = ("login_identities"."linked_at" is null)),
	CONSTRAINT "login_identities_subject_check" CHECK ("login_identities"."subject" is null or "login_identities"."subject" <> ''),
	CONSTRAINT "login_identities_revoked_check" CHECK (("login_identities"."revoked_at" is null) = ("login_identities"."revoked_by" is null))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "login_identities" ADD CONSTRAINT "login_identities_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_identities" ADD CONSTRAINT "login_identities_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "login_identities_live_subject_key" ON "login_identities" USING btree ("business_id","provider","subject") WHERE "login_identities"."revoked_at" is null;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'settings', 'consents', 'documents', 'conversations', 'turns'));