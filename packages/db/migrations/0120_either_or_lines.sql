ALTER TABLE "quote_lines" ADD COLUMN "either_or" text;--> statement-breakpoint
ALTER TABLE "quote_lines" ADD COLUMN "spare" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "quote_lines_either_or_counted" ON "quote_lines" USING btree ("business_id","quote_version_id","either_or") WHERE "quote_lines"."either_or" is not null and not "quote_lines"."spare";--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_spare_check" CHECK (not "quote_lines"."spare" or "quote_lines"."either_or" is not null);