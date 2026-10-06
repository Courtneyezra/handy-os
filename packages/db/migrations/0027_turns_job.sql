ALTER TABLE "turns" ADD COLUMN "job_id" uuid;--> statement-breakpoint
ALTER TABLE "turns" ADD CONSTRAINT "turns_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "turns_job_idx" ON "turns" USING btree ("business_id","job_id");