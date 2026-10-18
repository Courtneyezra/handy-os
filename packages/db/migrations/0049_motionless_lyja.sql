ALTER TABLE "cis_statements" DROP CONSTRAINT "cis_statements_month_key";--> statement-breakpoint
ALTER TABLE "cis_statements" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "cis_statements" ADD CONSTRAINT "cis_statements_month_key" UNIQUE("business_id","party_id","tax_month_starts_on","version");--> statement-breakpoint
ALTER TABLE "cis_statements" ADD CONSTRAINT "cis_statements_version_check" CHECK ("cis_statements"."version" > 0);