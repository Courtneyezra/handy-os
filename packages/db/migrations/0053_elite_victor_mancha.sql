DROP INDEX "case_files_open_party_key";--> statement-breakpoint
CREATE UNIQUE INDEX "case_files_open_job_key" ON "case_files" USING btree ("business_id","job_id") WHERE "case_files"."is_open";