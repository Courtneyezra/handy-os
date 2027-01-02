DROP INDEX "job_parts_partner_idx";--> statement-breakpoint
ALTER TABLE "job_parts" ADD COLUMN "partner_day" date;--> statement-breakpoint
UPDATE "job_parts" SET "partner_day" = "day";--> statement-breakpoint
ALTER TABLE "job_parts" ALTER COLUMN "partner_day" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "job_parts_partner_idx" ON "job_parts" USING btree ("business_id","partner_party_id","partner_day");--> statement-breakpoint
ALTER TABLE "job_parts" ADD CONSTRAINT "job_parts_day_check" CHECK ("job_parts"."partner_day" >= "job_parts"."day" and "job_parts"."partner_day" <= "job_parts"."day" + 7);