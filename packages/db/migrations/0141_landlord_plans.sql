CREATE TABLE "landlord_charges" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"period_number" integer NOT NULL,
	"period_start" date NOT NULL,
	"pence" integer NOT NULL,
	"homes" uuid[] NOT NULL,
	"status" text DEFAULT 'due' NOT NULL,
	"declines" integer DEFAULT 0 NOT NULL,
	"first_declined_on" date,
	"try_on" date,
	"trying_since" timestamp with time zone,
	"provider" text,
	"provider_reference" text,
	"paid_at" timestamp with time zone,
	"ledger_entry_id" uuid,
	"refund_reference" text,
	"refunded_at" timestamp with time zone,
	"refund_entry_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "landlord_charges_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "landlord_charges_period_key" UNIQUE("business_id","plan_id","period_number"),
	CONSTRAINT "landlord_charges_payment_key" UNIQUE("business_id","provider","provider_reference"),
	CONSTRAINT "landlord_charges_status_check" CHECK ("landlord_charges"."status" in ('due', 'failed', 'paid', 'refunded', 'void')),
	CONSTRAINT "landlord_charges_pence_check" CHECK ("landlord_charges"."pence" > 0),
	CONSTRAINT "landlord_charges_paid_check" CHECK (("landlord_charges"."status" in ('paid', 'refunded')) = ("landlord_charges"."paid_at" is not null) and ("landlord_charges"."paid_at" is null) = ("landlord_charges"."ledger_entry_id" is null) and ("landlord_charges"."paid_at" is null) = ("landlord_charges"."provider_reference" is null) and ("landlord_charges"."status" = 'refunded') = ("landlord_charges"."refunded_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "landlord_plan_homes" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"added_at" timestamp with time zone NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "landlord_plan_homes_business_id_id_pk" PRIMARY KEY("business_id","id")
);
--> statement-breakpoint
CREATE TABLE "landlord_plans" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"landlord_id" uuid NOT NULL,
	"status" text DEFAULT 'joining' NOT NULL,
	"agreement_version" integer NOT NULL,
	"agreed_at" timestamp with time zone NOT NULL,
	"agreed_by" text NOT NULL,
	"joined_on" date,
	"card_customer" text,
	"card_method" text,
	"card_brand" text,
	"card_last4" text,
	"card_page" text,
	"card_page_expires_at" timestamp with time zone,
	"spending_limit_pence" integer NOT NULL,
	"emergency_limit_pence" integer NOT NULL,
	"ends_on" date,
	"end_reason" text,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "landlord_plans_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "landlord_plans_status_check" CHECK ("landlord_plans"."status" in ('joining', 'active', 'ended')),
	CONSTRAINT "landlord_plans_end_reason_check" CHECK ("landlord_plans"."end_reason" in ('cooling_off', 'left', 'not_completed', 'erased')),
	CONSTRAINT "landlord_plans_agreed_by_check" CHECK ("landlord_plans"."agreed_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "landlord_plans_state_check" CHECK (("landlord_plans"."status" <> 'active' or "landlord_plans"."joined_on" is not null) and ("landlord_plans"."status" <> 'joining' or "landlord_plans"."joined_on" is null) and ("landlord_plans"."status" = 'ended') = ("landlord_plans"."ended_at" is not null) and ("landlord_plans"."ended_at" is null) = ("landlord_plans"."end_reason" is null)),
	CONSTRAINT "landlord_plans_limits_check" CHECK ("landlord_plans"."spending_limit_pence" >= 0 and "landlord_plans"."emergency_limit_pence" >= 0)
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "ledger_entries" DROP CONSTRAINT "ledger_entries_kind_check";--> statement-breakpoint
ALTER TABLE "landlord_charges" ADD CONSTRAINT "landlord_charges_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landlord_charges" ADD CONSTRAINT "landlord_charges_plan_fk" FOREIGN KEY ("business_id","plan_id") REFERENCES "public"."landlord_plans"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landlord_charges" ADD CONSTRAINT "landlord_charges_entry_fk" FOREIGN KEY ("business_id","ledger_entry_id") REFERENCES "public"."ledger_entries"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landlord_charges" ADD CONSTRAINT "landlord_charges_refund_entry_fk" FOREIGN KEY ("business_id","refund_entry_id") REFERENCES "public"."ledger_entries"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landlord_plan_homes" ADD CONSTRAINT "landlord_plan_homes_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landlord_plan_homes" ADD CONSTRAINT "landlord_plan_homes_plan_fk" FOREIGN KEY ("business_id","plan_id") REFERENCES "public"."landlord_plans"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landlord_plan_homes" ADD CONSTRAINT "landlord_plan_homes_property_fk" FOREIGN KEY ("business_id","property_id") REFERENCES "public"."properties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landlord_plans" ADD CONSTRAINT "landlord_plans_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landlord_plans" ADD CONSTRAINT "landlord_plans_landlord_fk" FOREIGN KEY ("business_id","landlord_id") REFERENCES "public"."landlords"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "landlord_plan_homes_live_key" ON "landlord_plan_homes" USING btree ("business_id","plan_id","property_id") WHERE "landlord_plan_homes"."removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "landlord_plans_live_key" ON "landlord_plans" USING btree ("business_id","landlord_id") WHERE "landlord_plans"."status" <> 'ended';--> statement-breakpoint
CREATE INDEX "landlord_plans_landlord_idx" ON "landlord_plans" USING btree ("business_id","landlord_id");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'landlords', 'landlord_notes', 'tenancies', 'home_papers', 'home_visits', 'home_visit_checks', 'landlord_plans', 'landlord_plan_homes', 'landlord_charges'));--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_kind_check" CHECK ("ledger_entries"."kind" in ('customer_payment', 'unallocated_receipt', 'contractor_payout_due', 'contractor_payout_paid', 'provider_fee', 'provider_settlement', 'hmrc_payment', 'adjustment', 'contractor_payout_reversed', 'welcome_gift', 'plan_fee', 'plan_fee_refund'));