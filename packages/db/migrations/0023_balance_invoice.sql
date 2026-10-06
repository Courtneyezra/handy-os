ALTER TABLE "invoices" ADD COLUMN "balance_presented_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "balance_due_on" date;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "balance_provider" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "balance_provider_reference" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "balance_pay_url" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_balance_presented_check" CHECK (("invoices"."balance_presented_at" is null) = ("invoices"."balance_due_on" is null));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_balance_provider_check" CHECK (("invoices"."balance_provider" is null) = ("invoices"."balance_provider_reference" is null) and ("invoices"."balance_provider" is null) = ("invoices"."balance_pay_url" is null));