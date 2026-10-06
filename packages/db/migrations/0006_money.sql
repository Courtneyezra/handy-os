CREATE TABLE "contractor_agreements" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"clauses" text[] NOT NULL,
	"accepted_at" timestamp with time zone NOT NULL,
	"review_due_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contractor_agreements_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "contractor_agreements_version_key" UNIQUE("business_id","party_id","version"),
	CONSTRAINT "contractor_agreements_version_check" CHECK ("contractor_agreements"."version" >= 1),
	CONSTRAINT "contractor_agreements_clauses_check" CHECK (cardinality("contractor_agreements"."clauses") >= 1)
);
--> statement-breakpoint
CREATE TABLE "contractor_tax_profiles" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"legal_name" text NOT NULL,
	"address" jsonb NOT NULL,
	"utr" text,
	"cis_status" text DEFAULT 'unverified' NOT NULL,
	"cis_verification_reference" text,
	"cis_verified_at" timestamp with time zone,
	"vat_registered" boolean DEFAULT false NOT NULL,
	"vat_number" text,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contractor_tax_profiles_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "contractor_tax_profiles_party_key" UNIQUE("business_id","party_id"),
	CONSTRAINT "contractor_tax_profiles_cis_status_check" CHECK ("contractor_tax_profiles"."cis_status" in ('unverified', 'registered_net', 'registered_gross')),
	CONSTRAINT "contractor_tax_profiles_updated_by_check" CHECK ("contractor_tax_profiles"."updated_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "contractor_tax_profiles_vat_check" CHECK ("contractor_tax_profiles"."vat_registered" = ("contractor_tax_profiles"."vat_number" is not null)),
	CONSTRAINT "contractor_tax_profiles_verified_check" CHECK ("contractor_tax_profiles"."cis_status" = 'unverified' or ("contractor_tax_profiles"."cis_verification_reference" is not null and "contractor_tax_profiles"."cis_verified_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"customer_party_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"lines" jsonb NOT NULL,
	"payment_option" text NOT NULL,
	"total_gross_pence" integer NOT NULL,
	"vat_pence" integer NOT NULL,
	"discount_pence" integer DEFAULT 0 NOT NULL,
	"due_on_acceptance_pence" integer NOT NULL,
	"cis_in_scope" boolean NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoices_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "invoices_number_key" UNIQUE("business_id","number"),
	CONSTRAINT "invoices_payment_option_check" CHECK ("invoices"."payment_option" in ('deposit_then_balance', 'pay_in_full')),
	CONSTRAINT "invoices_status_check" CHECK ("invoices"."status" in ('open', 'paid', 'void')),
	CONSTRAINT "invoices_amounts_check" CHECK ("invoices"."total_gross_pence" >= 0 and "invoices"."vat_pence" >= 0 and "invoices"."discount_pence" >= 0 and "invoices"."due_on_acceptance_pence" >= 0),
	CONSTRAINT "invoices_within_total_check" CHECK ("invoices"."vat_pence" <= "invoices"."total_gross_pence" and "invoices"."due_on_acceptance_pence" <= "invoices"."total_gross_pence"),
	CONSTRAINT "invoices_number_check" CHECK ("invoices"."number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"job_id" uuid,
	"occurred_at" timestamp with time zone NOT NULL,
	"tax_point" date,
	"recorded_by" text NOT NULL,
	"txid" bigint DEFAULT txid_current() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_entries_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "ledger_entries_kind_check" CHECK ("ledger_entries"."kind" in ('customer_payment', 'contractor_payout_due', 'contractor_payout_paid', 'provider_fee', 'provider_settlement', 'hmrc_payment', 'adjustment')),
	CONSTRAINT "ledger_entries_recorded_by_check" CHECK ("ledger_entries"."recorded_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$')
);
--> statement-breakpoint
CREATE TABLE "ledger_postings" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"account" text NOT NULL,
	"direction" text NOT NULL,
	"amount_pence" integer NOT NULL,
	"job_id" uuid,
	"party_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_postings_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "ledger_postings_account_check" CHECK ("ledger_postings"."account" in ('provider_clearing', 'bank', 'vat_control', 'cis_control', 'contractor_payable', 'owner_equity', 'sales', 'subcontract_labour', 'materials', 'irrecoverable_vat', 'payment_fees')),
	CONSTRAINT "ledger_postings_direction_check" CHECK ("ledger_postings"."direction" in ('debit', 'credit')),
	CONSTRAINT "ledger_postings_amount_check" CHECK ("ledger_postings"."amount_pence" > 0)
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_pence" integer NOT NULL,
	"tax_point" date NOT NULL,
	"vat_pence" integer NOT NULL,
	"vat_due_pence" integer NOT NULL,
	"vat_scheme" text NOT NULL,
	"provider" text NOT NULL,
	"provider_reference" text NOT NULL,
	"ledger_entry_id" uuid NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "payments_provider_reference_key" UNIQUE("business_id","provider","provider_reference"),
	CONSTRAINT "payments_kind_check" CHECK ("payments"."kind" in ('deposit', 'balance', 'full')),
	CONSTRAINT "payments_vat_scheme_check" CHECK ("payments"."vat_scheme" in ('not_registered', 'standard', 'flat_rate')),
	CONSTRAINT "payments_amount_check" CHECK ("payments"."amount_pence" > 0),
	CONSTRAINT "payments_vat_check" CHECK ("payments"."vat_pence" >= 0 and "payments"."vat_due_pence" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payouts" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"contractor_party_id" uuid NOT NULL,
	"statement_number" integer NOT NULL,
	"labour_pence" integer NOT NULL,
	"materials_pence" integer NOT NULL,
	"cis_in_scope" boolean NOT NULL,
	"cis_status" text NOT NULL,
	"cis_deduction_bps" integer NOT NULL,
	"cis_deduction_pence" integer NOT NULL,
	"self_billed" boolean NOT NULL,
	"vat_pence" integer NOT NULL,
	"reverse_charge" boolean NOT NULL,
	"reverse_charge_vat_pence" integer NOT NULL,
	"net_pence" integer NOT NULL,
	"signed_off_at" timestamp with time zone NOT NULL,
	"due_entry_id" uuid NOT NULL,
	"status" text DEFAULT 'due' NOT NULL,
	"paid_at" timestamp with time zone,
	"paid_on" date,
	"paid_entry_id" uuid,
	"provider" text,
	"provider_reference" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payouts_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "payouts_statement_number_key" UNIQUE("business_id","statement_number"),
	CONSTRAINT "payouts_job_contractor_key" UNIQUE("business_id","job_id","contractor_party_id"),
	CONSTRAINT "payouts_cis_status_check" CHECK ("payouts"."cis_status" in ('unverified', 'registered_net', 'registered_gross')),
	CONSTRAINT "payouts_status_check" CHECK ("payouts"."status" in ('due', 'paid')),
	CONSTRAINT "payouts_amounts_check" CHECK ("payouts"."labour_pence" >= 0 and "payouts"."materials_pence" >= 0 and "payouts"."cis_deduction_bps" >= 0 and "payouts"."cis_deduction_pence" >= 0 and "payouts"."vat_pence" >= 0 and "payouts"."reverse_charge_vat_pence" >= 0 and "payouts"."net_pence" >= 0),
	CONSTRAINT "payouts_deduction_check" CHECK ("payouts"."cis_deduction_pence" <= "payouts"."labour_pence" and ("payouts"."cis_in_scope" or "payouts"."cis_deduction_pence" = 0)),
	CONSTRAINT "payouts_net_check" CHECK ("payouts"."net_pence" = "payouts"."labour_pence" + "payouts"."materials_pence" + "payouts"."vat_pence" - "payouts"."cis_deduction_pence"),
	CONSTRAINT "payouts_vat_check" CHECK ((not "payouts"."reverse_charge" or ("payouts"."self_billed" and "payouts"."vat_pence" = 0)) and ("payouts"."reverse_charge" or "payouts"."reverse_charge_vat_pence" = 0)),
	CONSTRAINT "payouts_paid_check" CHECK (("payouts"."status" = 'paid') = ("payouts"."paid_at" is not null) and ("payouts"."paid_at" is null) = ("payouts"."paid_on" is null) and ("payouts"."paid_at" is null) = ("payouts"."paid_entry_id" is null)),
	CONSTRAINT "payouts_statement_number_check" CHECK ("payouts"."statement_number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "self_billing_agreements" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"review_due_on" date NOT NULL,
	"agreed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "self_billing_agreements_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "self_billing_agreements_dates_check" CHECK ("self_billing_agreements"."review_due_on" > "self_billing_agreements"."starts_on" and ("self_billing_agreements"."ends_on" is null or "self_billing_agreements"."ends_on" >= "self_billing_agreements"."starts_on"))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "contractor_agreements" ADD CONSTRAINT "contractor_agreements_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractor_agreements" ADD CONSTRAINT "contractor_agreements_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractor_tax_profiles" ADD CONSTRAINT "contractor_tax_profiles_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractor_tax_profiles" ADD CONSTRAINT "contractor_tax_profiles_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_customer_party_fk" FOREIGN KEY ("business_id","customer_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_postings" ADD CONSTRAINT "ledger_postings_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_postings" ADD CONSTRAINT "ledger_postings_entry_fk" FOREIGN KEY ("business_id","entry_id") REFERENCES "public"."ledger_entries"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_postings" ADD CONSTRAINT "ledger_postings_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_postings" ADD CONSTRAINT "ledger_postings_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_invoice_fk" FOREIGN KEY ("business_id","invoice_id") REFERENCES "public"."invoices"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_ledger_entry_fk" FOREIGN KEY ("business_id","ledger_entry_id") REFERENCES "public"."ledger_entries"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_contractor_party_fk" FOREIGN KEY ("business_id","contractor_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_due_entry_fk" FOREIGN KEY ("business_id","due_entry_id") REFERENCES "public"."ledger_entries"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_paid_entry_fk" FOREIGN KEY ("business_id","paid_entry_id") REFERENCES "public"."ledger_entries"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "self_billing_agreements" ADD CONSTRAINT "self_billing_agreements_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "self_billing_agreements" ADD CONSTRAINT "self_billing_agreements_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_live_job_key" ON "invoices" USING btree ("business_id","job_id") WHERE "invoices"."status" <> 'void';--> statement-breakpoint
CREATE INDEX "ledger_entries_job_idx" ON "ledger_entries" USING btree ("business_id","job_id");--> statement-breakpoint
CREATE INDEX "ledger_postings_entry_idx" ON "ledger_postings" USING btree ("business_id","entry_id");--> statement-breakpoint
CREATE INDEX "ledger_postings_account_idx" ON "ledger_postings" USING btree ("business_id","account");--> statement-breakpoint
CREATE INDEX "ledger_postings_job_idx" ON "ledger_postings" USING btree ("business_id","job_id");--> statement-breakpoint
CREATE INDEX "payments_invoice_idx" ON "payments" USING btree ("business_id","invoice_id");--> statement-breakpoint
CREATE INDEX "payouts_contractor_idx" ON "payouts" USING btree ("business_id","contractor_party_id","paid_on");--> statement-breakpoint
CREATE UNIQUE INDEX "self_billing_agreements_live_key" ON "self_billing_agreements" USING btree ("business_id","party_id") WHERE "self_billing_agreements"."ends_on" is null;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'settings', 'consents', 'documents', 'conversations', 'turns', 'sender_identities', 'calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements'));