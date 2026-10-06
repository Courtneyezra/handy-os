CREATE TABLE "bookings" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"contractor_party_id" uuid NOT NULL,
	"status" text NOT NULL,
	"slot" text NOT NULL,
	"days" date[] NOT NULL,
	"first_day" date NOT NULL,
	"last_day" date NOT NULL,
	"minutes" integer NOT NULL,
	"held_by" text NOT NULL,
	"held_at" timestamp with time zone NOT NULL,
	"hold_expires_at" timestamp with time zone NOT NULL,
	"confirmed_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	"released_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bookings_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "bookings_status_check" CHECK ("bookings"."status" in ('held', 'confirmed', 'released')),
	CONSTRAINT "bookings_slot_check" CHECK ("bookings"."slot" in ('am', 'pm', 'full_day')),
	CONSTRAINT "bookings_released_reason_check" CHECK ("bookings"."released_reason" in ('replaced', 'payment_failed', 'slot_taken')),
	CONSTRAINT "bookings_held_by_check" CHECK ("bookings"."held_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "bookings_days_check" CHECK (cardinality("bookings"."days") >= 1 and "bookings"."first_day" = "bookings"."days"[1] and "bookings"."last_day" = "bookings"."days"[cardinality("bookings"."days")] and "bookings"."first_day" <= "bookings"."last_day"),
	CONSTRAINT "bookings_minutes_check" CHECK ("bookings"."minutes" > 0),
	CONSTRAINT "bookings_hold_check" CHECK ("bookings"."hold_expires_at" > "bookings"."held_at"),
	CONSTRAINT "bookings_confirmed_check" CHECK (("bookings"."status" = 'confirmed') = ("bookings"."confirmed_at" is not null)),
	CONSTRAINT "bookings_released_check" CHECK (("bookings"."status" = 'released') = ("bookings"."released_at" is not null) and ("bookings"."released_at" is null) = ("bookings"."released_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "checkouts" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"quote_version_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"payment_option" text NOT NULL,
	"lines" jsonb NOT NULL,
	"terms" jsonb NOT NULL,
	"amount_pence" integer NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"provider" text,
	"provider_reference" text,
	"pay_url" text,
	"invoice_id" uuid,
	"payment_id" uuid,
	"paid_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checkouts_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "checkouts_payment_option_check" CHECK ("checkouts"."payment_option" in ('deposit_then_balance', 'pay_in_full')),
	CONSTRAINT "checkouts_status_check" CHECK ("checkouts"."status" in ('open', 'paid', 'abandoned', 'failed')),
	CONSTRAINT "checkouts_amount_check" CHECK ("checkouts"."amount_pence" > 0),
	CONSTRAINT "checkouts_provider_check" CHECK (("checkouts"."provider" is null) = ("checkouts"."provider_reference" is null) and ("checkouts"."provider" is null) = ("checkouts"."pay_url" is null)),
	CONSTRAINT "checkouts_paid_check" CHECK (("checkouts"."status" = 'paid') = ("checkouts"."paid_at" is not null) and ("checkouts"."paid_at" is null) = ("checkouts"."invoice_id" is null) and ("checkouts"."paid_at" is null) = ("checkouts"."payment_id" is null)),
	CONSTRAINT "checkouts_closed_check" CHECK (("checkouts"."status" in ('abandoned', 'failed')) = ("checkouts"."closed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "quote_links" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"quote_id" uuid NOT NULL,
	"token" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_links_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "quote_links_quote_key" UNIQUE("business_id","quote_id"),
	CONSTRAINT "quote_links_token_key" UNIQUE("business_id","token"),
	CONSTRAINT "quote_links_created_by_check" CHECK ("quote_links"."created_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "quote_links_token_check" CHECK (length("quote_links"."token") >= 32)
);
--> statement-breakpoint
CREATE TABLE "quote_price_locks" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"quote_version_id" uuid NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"locked_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_price_locks_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "quote_price_locks_version_key" UNIQUE("business_id","quote_version_id"),
	CONSTRAINT "quote_price_locks_window_check" CHECK ("quote_price_locks"."locked_until" > "quote_price_locks"."opened_at")
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "quote_versions" ADD COLUMN "reissue_kind" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_contractor_party_fk" FOREIGN KEY ("business_id","contractor_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_quote_version_fk" FOREIGN KEY ("business_id","quote_version_id") REFERENCES "public"."quote_versions"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_booking_fk" FOREIGN KEY ("business_id","booking_id") REFERENCES "public"."bookings"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_invoice_fk" FOREIGN KEY ("business_id","invoice_id") REFERENCES "public"."invoices"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_payment_fk" FOREIGN KEY ("business_id","payment_id") REFERENCES "public"."payments"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_links" ADD CONSTRAINT "quote_links_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_links" ADD CONSTRAINT "quote_links_quote_fk" FOREIGN KEY ("business_id","quote_id") REFERENCES "public"."quotes"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_price_locks" ADD CONSTRAINT "quote_price_locks_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_price_locks" ADD CONSTRAINT "quote_price_locks_version_fk" FOREIGN KEY ("business_id","quote_version_id") REFERENCES "public"."quote_versions"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bookings_live_job_key" ON "bookings" USING btree ("business_id","job_id") WHERE "bookings"."status" in ('held', 'confirmed');--> statement-breakpoint
CREATE INDEX "bookings_contractor_idx" ON "bookings" USING btree ("business_id","contractor_party_id","first_day","last_day");--> statement-breakpoint
CREATE UNIQUE INDEX "checkouts_open_job_key" ON "checkouts" USING btree ("business_id","job_id") WHERE "checkouts"."status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "checkouts_provider_reference_key" ON "checkouts" USING btree ("business_id","provider","provider_reference") WHERE "checkouts"."provider_reference" is not null;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'sender_identities', 'calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts'));--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_reissue_kind_check" CHECK ("quote_versions"."reissue_kind" in ('uplift', 'held', 'renewal'));--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_reissue_check" CHECK ("quote_versions"."reissue_kind" is null or ("quote_versions"."supersedes_version_id" is not null and "quote_versions"."status" in ('approved', 'superseded')));