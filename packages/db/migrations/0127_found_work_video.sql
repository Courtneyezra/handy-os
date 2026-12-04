ALTER TABLE "documents" DROP CONSTRAINT "documents_kind_check";--> statement-breakpoint
ALTER TABLE "extra_work" DROP CONSTRAINT "extra_work_status_check";--> statement-breakpoint
ALTER TABLE "extra_work" DROP CONSTRAINT "extra_work_priced_check";--> statement-breakpoint
ALTER TABLE "extra_work" DROP CONSTRAINT "extra_work_found_check";--> statement-breakpoint
ALTER TABLE "extra_work" DROP CONSTRAINT "extra_work_accepted_check";--> statement-breakpoint
DROP INDEX "extra_work_open_key";--> statement-breakpoint
ALTER TABLE "extra_work" ADD COLUMN "video_id" uuid;--> statement-breakpoint
ALTER TABLE "extra_work" ADD COLUMN "video_words" text;--> statement-breakpoint
ALTER TABLE "extra_work" ADD COLUMN "questions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "extra_work" ADD COLUMN "replaced_lines" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "extra_work" ADD COLUMN "answer" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "extra_work_open_key" ON "extra_work" USING btree ("business_id","job_id") WHERE "extra_work"."status" in ('pricing', 'asking', 'checking', 'proposed', 'held');--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_kind_check" CHECK ("documents"."kind" in ('customer_photo', 'customer_video', 'before', 'after', 'signature', 'invoice_pdf', 'certificate', 'quote_pdf', 'call_recording', 'voice_note_transcript', 'receipt', 'price_photo', 'extra_work_photo', 'extra_work_video', 'profile_photo', 'work_example', 'team_photo'));--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_status_check" CHECK ("extra_work"."status" in ('pricing', 'asking', 'checking', 'proposed', 'held', 'accepted', 'declined', 'withdrawn'));--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_priced_check" CHECK (("extra_work"."quote_version_id" is null) = ("extra_work"."line_key" is null) and ("extra_work"."quote_version_id" is not null or ("extra_work"."description" is not null and "extra_work"."status" in ('pricing', 'asking', 'held', 'declined', 'withdrawn'))));--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_found_check" CHECK (("extra_work"."description" is null) = ("extra_work"."found_by" is null) and ("extra_work"."description" is not null or "extra_work"."status" not in ('pricing', 'asking', 'checking')) and ("extra_work"."description" is not null or "extra_work"."video_id" is null) and "extra_work"."corrections" between 0 and 1);--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_accepted_check" CHECK (("extra_work"."status" = 'accepted') = ("extra_work"."accepted_by" is not null) and ("extra_work"."task_id" is null or "extra_work"."status" = 'accepted'));