CREATE TABLE "travel_times" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"from_key" text NOT NULL,
	"to_key" text NOT NULL,
	"minutes" integer NOT NULL,
	"metres" integer NOT NULL,
	"source" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "travel_times_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "travel_times_leg_key" UNIQUE("business_id","from_key","to_key"),
	CONSTRAINT "travel_times_source_check" CHECK ("travel_times"."source" in ('osrm', 'estimate')),
	CONSTRAINT "travel_times_keys_check" CHECK (char_length("travel_times"."from_key") between 1 and 32 and char_length("travel_times"."to_key") between 1 and 32 and "travel_times"."from_key" <> "travel_times"."to_key"),
	CONSTRAINT "travel_times_minutes_check" CHECK ("travel_times"."minutes" >= 0 and "travel_times"."minutes" <= 1440),
	CONSTRAINT "travel_times_metres_check" CHECK ("travel_times"."metres" >= 0)
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "travel_times" ADD CONSTRAINT "travel_times_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts'));