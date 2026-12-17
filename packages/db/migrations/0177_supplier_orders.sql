CREATE TABLE "merchant_branches" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"merchant" text NOT NULL,
	"name" text NOT NULL,
	"postcode" text NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"opens_at" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "merchant_branches_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "merchant_branches_name_key" UNIQUE("business_id","merchant","name"),
	CONSTRAINT "merchant_branches_merchant_check" CHECK ("merchant_branches"."merchant" in ('screwfix', 'travis_perkins', 'jewson', 'selco')),
	CONSTRAINT "merchant_branches_opens_check" CHECK ("merchant_branches"."opens_at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "merchant_branches_point_check" CHECK ("merchant_branches"."latitude" between -90 and 90 and "merchant_branches"."longitude" between -180 and 180)
);
--> statement-breakpoint
CREATE TABLE "supplier_order_lines" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"sku_id" uuid NOT NULL,
	"name" text NOT NULL,
	"supplier_item_number" text NOT NULL,
	"quantity" integer NOT NULL,
	"unit_cost_pence" integer NOT NULL,
	"allowance_pence" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_order_lines_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "supplier_order_lines_sku_key" UNIQUE("business_id","order_id","sku_id"),
	CONSTRAINT "supplier_order_lines_quantity_check" CHECK ("supplier_order_lines"."quantity" >= 1),
	CONSTRAINT "supplier_order_lines_pence_check" CHECK ("supplier_order_lines"."unit_cost_pence" >= 0 and "supplier_order_lines"."allowance_pence" >= 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_orders" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"assignment_id" uuid NOT NULL,
	"quote_version_id" uuid NOT NULL,
	"merchant" text NOT NULL,
	"branch_id" uuid,
	"day" date NOT NULL,
	"state" text DEFAULT 'prepared' NOT NULL,
	"withdrawn_reason" text,
	"withdrawn_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_orders_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "supplier_orders_merchant_check" CHECK ("supplier_orders"."merchant" in ('screwfix', 'travis_perkins', 'jewson', 'selco')),
	CONSTRAINT "supplier_orders_state_check" CHECK ("supplier_orders"."state" in ('prepared', 'withdrawn')),
	CONSTRAINT "supplier_orders_withdrawn_reason_check" CHECK ("supplier_orders"."withdrawn_reason" in ('job_cancelled', 'work_changed', 'day_changed', 'lead_changed')),
	CONSTRAINT "supplier_orders_withdrawn_check" CHECK (("supplier_orders"."state" = 'withdrawn') = ("supplier_orders"."withdrawn_at" is not null) and ("supplier_orders"."state" = 'withdrawn') = ("supplier_orders"."withdrawn_reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "merchant_branches" ADD CONSTRAINT "merchant_branches_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_order_lines" ADD CONSTRAINT "supplier_order_lines_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_order_lines" ADD CONSTRAINT "supplier_order_lines_order_fk" FOREIGN KEY ("business_id","order_id") REFERENCES "public"."supplier_orders"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_order_lines" ADD CONSTRAINT "supplier_order_lines_sku_fk" FOREIGN KEY ("business_id","sku_id") REFERENCES "public"."skus"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD CONSTRAINT "supplier_orders_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD CONSTRAINT "supplier_orders_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD CONSTRAINT "supplier_orders_assignment_fk" FOREIGN KEY ("business_id","assignment_id") REFERENCES "public"."assignments"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD CONSTRAINT "supplier_orders_quote_version_fk" FOREIGN KEY ("business_id","quote_version_id") REFERENCES "public"."quote_versions"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD CONSTRAINT "supplier_orders_branch_fk" FOREIGN KEY ("business_id","branch_id") REFERENCES "public"."merchant_branches"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_orders_live_key" ON "supplier_orders" USING btree ("business_id","job_id","merchant") WHERE "supplier_orders"."state" = 'prepared';--> statement-breakpoint
CREATE INDEX "supplier_orders_job_idx" ON "supplier_orders" USING btree ("business_id","job_id");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'on_call_nights', 'night_visits', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims', 'picks_alerts', 'gap_offers', 'inbound_receipts', 'email_log', 'landlords', 'landlord_notes', 'tenancies', 'home_papers', 'gas_cards', 'home_issues', 'home_places', 'home_items', 'home_visits', 'home_visit_checks', 'landlord_plans', 'landlord_recaps', 'landlord_plan_homes', 'landlord_charges', 'notes', 'spam_tags', 'merchant_branches', 'supplier_orders', 'supplier_order_lines'));