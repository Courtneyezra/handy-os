ALTER TABLE "home_papers" DROP CONSTRAINT "home_papers_filed_key";--> statement-breakpoint
ALTER TABLE "home_papers" DROP CONSTRAINT "home_papers_kind_check";--> statement-breakpoint
ALTER TABLE "home_papers" ADD COLUMN "issued_on" date;--> statement-breakpoint
ALTER TABLE "home_papers" ADD COLUMN "reference" text;--> statement-breakpoint
ALTER TABLE "home_papers" ADD COLUMN "given_to_tenant" boolean;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "bedrooms" integer;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "no_gas" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "home_papers" ADD CONSTRAINT "home_papers_filed_key" UNIQUE NULLS NOT DISTINCT("business_id","property_id","kind","document_id","due_on","issued_on","reference","given_to_tenant");--> statement-breakpoint
ALTER TABLE "home_papers" ADD CONSTRAINT "home_papers_kind_check" CHECK ("home_papers"."kind" in ('gas_safety', 'electrical', 'energy', 'licence'));