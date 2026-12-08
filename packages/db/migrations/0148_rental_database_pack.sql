ALTER TABLE "home_papers" DROP CONSTRAINT "home_papers_kind_check";--> statement-breakpoint
ALTER TABLE "home_papers" ADD COLUMN "issued_on" date;--> statement-breakpoint
ALTER TABLE "home_papers" ADD COLUMN "reference" text;--> statement-breakpoint
ALTER TABLE "home_papers" ADD COLUMN "given_to_tenant" boolean;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "bedrooms" integer;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "no_gas" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "home_papers" ADD CONSTRAINT "home_papers_kind_check" CHECK ("home_papers"."kind" in ('gas_safety', 'electrical', 'energy', 'licence'));