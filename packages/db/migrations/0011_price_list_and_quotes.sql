CREATE TABLE "quote_line_materials" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"quote_line_id" uuid NOT NULL,
	"sku_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"unit_cost_pence" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_line_materials_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "quote_line_materials_sku_key" UNIQUE("business_id","quote_line_id","sku_id"),
	CONSTRAINT "quote_line_materials_quantity_check" CHECK ("quote_line_materials"."quantity" >= 1 and "quote_line_materials"."quantity" <= 500),
	CONSTRAINT "quote_line_materials_cost_check" CHECK ("quote_line_materials"."unit_cost_pence" >= 0)
);
--> statement-breakpoint
CREATE TABLE "quote_lines" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"quote_version_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"line_key" text NOT NULL,
	"description" text NOT NULL,
	"category" text NOT NULL,
	"price_basis" text NOT NULL,
	"sku_id" uuid,
	"unit_count" integer,
	"selected_tier" text,
	"fixed_tier" text,
	"minutes" integer NOT NULL,
	"ai_minutes" integer,
	"minutes_low" integer,
	"minutes_high" integer,
	"allowance_minutes" integer DEFAULT 0 NOT NULL,
	"time_source" text NOT NULL,
	"confidence" text,
	"check_this" boolean DEFAULT false NOT NULL,
	"check_reason" text,
	"flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"assumptions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"not_included" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"unresolved" text,
	"requires_material_collection" boolean DEFAULT false NOT NULL,
	"reference_pence" integer NOT NULL,
	"suggested_pence" integer NOT NULL,
	"ai_labour_pence" integer,
	"labour_pence" integer NOT NULL,
	"floor_pence" integer,
	"ceiling_pence" integer,
	"materials_cost_pence" integer DEFAULT 0 NOT NULL,
	"materials_pence" integer DEFAULT 0 NOT NULL,
	"adjustment_pence" integer DEFAULT 0 NOT NULL,
	"vat_rate_bps" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_lines_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "quote_lines_position_key" UNIQUE("business_id","quote_version_id","position"),
	CONSTRAINT "quote_lines_line_key" UNIQUE("business_id","quote_version_id","line_key"),
	CONSTRAINT "quote_lines_category_check" CHECK ("quote_lines"."category" in ('general_fixing', 'flat_pack', 'tv_mounting', 'carpentry', 'plumbing_minor', 'electrical_minor', 'painting', 'tiling', 'plastering', 'lock_change', 'guttering', 'pressure_washing', 'fencing', 'garden_maintenance', 'bathroom_fitting', 'kitchen_fitting', 'door_fitting', 'flooring', 'curtain_blinds', 'silicone_sealant', 'shelving', 'furniture_repair', 'waste_removal', 'other')),
	CONSTRAINT "quote_lines_price_basis_check" CHECK ("quote_lines"."price_basis" in ('model', 'catalogue', 'fixed_tier', 'reference', 'scaled')),
	CONSTRAINT "quote_lines_time_source_check" CHECK ("quote_lines"."time_source" in ('history', 'model', 'fallback', 'catalogue', 'handyman', 'operator')),
	CONSTRAINT "quote_lines_confidence_check" CHECK ("quote_lines"."confidence" in ('low', 'medium', 'high')),
	CONSTRAINT "quote_lines_minutes_check" CHECK ("quote_lines"."minutes" >= 0 and "quote_lines"."allowance_minutes" >= 0 and ("quote_lines"."ai_minutes" is null or "quote_lines"."ai_minutes" >= 0)),
	CONSTRAINT "quote_lines_money_check" CHECK ("quote_lines"."labour_pence" >= 0 and "quote_lines"."materials_cost_pence" >= 0 and "quote_lines"."materials_pence" >= 0 and "quote_lines"."labour_pence" + "quote_lines"."materials_pence" + "quote_lines"."adjustment_pence" >= 0 and "quote_lines"."reference_pence" >= 0 and "quote_lines"."suggested_pence" >= 0),
	CONSTRAINT "quote_lines_guardrail_check" CHECK (("quote_lines"."floor_pence" is null) = ("quote_lines"."ceiling_pence" is null) and ("quote_lines"."floor_pence" is null or ("quote_lines"."floor_pence" <= "quote_lines"."ceiling_pence" and "quote_lines"."labour_pence" between "quote_lines"."floor_pence" and "quote_lines"."ceiling_pence"))),
	CONSTRAINT "quote_lines_catalogue_check" CHECK ("quote_lines"."price_basis" <> 'catalogue' or "quote_lines"."sku_id" is not null),
	CONSTRAINT "quote_lines_vat_check" CHECK ("quote_lines"."vat_rate_bps" >= 0 and "quote_lines"."vat_rate_bps" <= 10000)
);
--> statement-breakpoint
CREATE TABLE "quote_versions" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"quote_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"status" text NOT NULL,
	"supersedes_version_id" uuid,
	"scope_version" integer NOT NULL,
	"created_by" text NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"declined_by" text,
	"declined_at" timestamp with time zone,
	"envelope_check" text,
	"envelope_breaches" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"engine_total_pence" integer NOT NULL,
	"labour_pence" integer NOT NULL,
	"batch_discount_percent" double precision DEFAULT 0 NOT NULL,
	"discount_pence" integer DEFAULT 0 NOT NULL,
	"materials_pence" integer DEFAULT 0 NOT NULL,
	"structural_pence" integer DEFAULT 0 NOT NULL,
	"total_pence" integer NOT NULL,
	"deposit_pence" integer NOT NULL,
	"band_low_pence" integer,
	"band_high_pence" integer,
	"pricing" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"messaging" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_versions_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "quote_versions_number_key" UNIQUE("business_id","quote_id","version_no"),
	CONSTRAINT "quote_versions_status_check" CHECK ("quote_versions"."status" in ('draft', 'approved', 'held', 'declined', 'superseded')),
	CONSTRAINT "quote_versions_envelope_check" CHECK ("quote_versions"."envelope_check" in ('inside', 'outside')),
	CONSTRAINT "quote_versions_created_by_check" CHECK ("quote_versions"."created_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "quote_versions_approved_by_check" CHECK ("quote_versions"."approved_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "quote_versions_declined_by_check" CHECK ("quote_versions"."declined_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "quote_versions_number_check" CHECK ("quote_versions"."version_no" >= 1),
	CONSTRAINT "quote_versions_approved_check" CHECK (("quote_versions"."approved_at" is null) = ("quote_versions"."approved_by" is null)),
	CONSTRAINT "quote_versions_declined_check" CHECK (("quote_versions"."declined_at" is null) = ("quote_versions"."declined_by" is null)),
	CONSTRAINT "quote_versions_approver_check" CHECK ("quote_versions"."approved_by" is null or "quote_versions"."approved_by" like 'party:%'),
	CONSTRAINT "quote_versions_status_approver_check" CHECK (("quote_versions"."status" <> 'approved' or "quote_versions"."approved_by" is not null) and ("quote_versions"."status" <> 'declined' or "quote_versions"."declined_by" is not null) and ("quote_versions"."status" not in ('draft', 'held') or "quote_versions"."approved_by" is null)),
	CONSTRAINT "quote_versions_held_check" CHECK ("quote_versions"."status" <> 'held' or ("quote_versions"."envelope_check" = 'outside' and jsonb_array_length("quote_versions"."envelope_breaches") > 0)),
	CONSTRAINT "quote_versions_money_check" CHECK ("quote_versions"."labour_pence" >= 0 and "quote_versions"."discount_pence" >= 0 and "quote_versions"."materials_pence" >= 0 and "quote_versions"."structural_pence" >= 0 and "quote_versions"."total_pence" >= 0 and "quote_versions"."deposit_pence" >= 0 and "quote_versions"."deposit_pence" <= "quote_versions"."total_pence" and "quote_versions"."engine_total_pence" >= 0)
);
--> statement-breakpoint
CREATE TABLE "quotes" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quotes_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "quotes_job_key" UNIQUE("business_id","job_id")
);
--> statement-breakpoint
CREATE TABLE "skus" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"code" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"customer_description" text,
	"unit_label" text,
	"shape" text,
	"price_pence" integer,
	"schedule_minutes" integer,
	"price_per_unit_pence" integer,
	"minimum_units" integer,
	"minutes_per_unit" integer,
	"setup_minutes" integer,
	"tiers" jsonb,
	"off_peak_weekend_premium_pence" integer DEFAULT 0 NOT NULL,
	"unit_cost_pence" integer,
	"supplier" text,
	"supplier_item_number" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skus_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "skus_code_key" UNIQUE("business_id","code"),
	CONSTRAINT "skus_kind_check" CHECK ("skus"."kind" in ('service', 'material')),
	CONSTRAINT "skus_category_check" CHECK ("skus"."category" in ('general_fixing', 'flat_pack', 'tv_mounting', 'carpentry', 'plumbing_minor', 'electrical_minor', 'painting', 'tiling', 'plastering', 'lock_change', 'guttering', 'pressure_washing', 'fencing', 'garden_maintenance', 'bathroom_fitting', 'kitchen_fitting', 'door_fitting', 'flooring', 'curtain_blinds', 'silicone_sealant', 'shelving', 'furniture_repair', 'waste_removal', 'other')),
	CONSTRAINT "skus_shape_check" CHECK ("skus"."shape" in ('fixed', 'per_unit', 'tiered')),
	CONSTRAINT "skus_material_check" CHECK ("skus"."kind" <> 'material' or ("skus"."shape" is null and "skus"."unit_cost_pence" is not null and "skus"."unit_cost_pence" >= 0)),
	CONSTRAINT "skus_service_check" CHECK ("skus"."kind" <> 'service' or ("skus"."unit_cost_pence" is null and case "skus"."shape"
        when 'fixed' then "skus"."price_pence" is not null and "skus"."price_pence" >= 0 and "skus"."schedule_minutes" is not null and "skus"."schedule_minutes" >= 0
        when 'per_unit' then "skus"."price_per_unit_pence" is not null and "skus"."price_per_unit_pence" >= 0 and "skus"."minutes_per_unit" is not null and "skus"."minutes_per_unit" >= 0
        when 'tiered' then "skus"."tiers" is not null and jsonb_typeof("skus"."tiers") = 'array' and jsonb_array_length("skus"."tiers") > 0
        else false end)),
	CONSTRAINT "skus_premium_check" CHECK ("skus"."off_peak_weekend_premium_pence" >= 0)
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "quote_line_materials" ADD CONSTRAINT "quote_line_materials_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_line_materials" ADD CONSTRAINT "quote_line_materials_line_fk" FOREIGN KEY ("business_id","quote_line_id") REFERENCES "public"."quote_lines"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_line_materials" ADD CONSTRAINT "quote_line_materials_sku_fk" FOREIGN KEY ("business_id","sku_id") REFERENCES "public"."skus"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_version_fk" FOREIGN KEY ("business_id","quote_version_id") REFERENCES "public"."quote_versions"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_sku_fk" FOREIGN KEY ("business_id","sku_id") REFERENCES "public"."skus"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_quote_fk" FOREIGN KEY ("business_id","quote_id") REFERENCES "public"."quotes"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_supersedes_fk" FOREIGN KEY ("business_id","supersedes_version_id") REFERENCES "public"."quote_versions"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "skus_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "quote_versions_current_key" ON "quote_versions" USING btree ("business_id","quote_id") WHERE "quote_versions"."status" in ('draft', 'approved');--> statement-breakpoint
CREATE UNIQUE INDEX "quote_versions_held_key" ON "quote_versions" USING btree ("business_id","quote_id") WHERE "quote_versions"."status" = 'held';--> statement-breakpoint
CREATE INDEX "skus_kind_idx" ON "skus" USING btree ("business_id","kind","category");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'consents', 'documents', 'conversations', 'turns', 'sender_identities', 'calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials'));