ALTER TABLE "documents" DROP CONSTRAINT "documents_kind_check";--> statement-breakpoint
ALTER TABLE "exceptions" DROP CONSTRAINT "exceptions_kind_check";--> statement-breakpoint
ALTER TABLE "extra_work" DROP CONSTRAINT "extra_work_status_check";--> statement-breakpoint
ALTER TABLE "quote_versions" DROP CONSTRAINT "quote_versions_approver_check";--> statement-breakpoint
ALTER TABLE "quote_versions" DROP CONSTRAINT "quote_versions_held_check";--> statement-breakpoint
DROP INDEX "extra_work_open_key";--> statement-breakpoint
ALTER TABLE "extra_work" ALTER COLUMN "quote_version_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "extra_work" ALTER COLUMN "line_key" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "extra_work" ALTER COLUMN "minutes" SET DEFAULT 0;--> statement-breakpoint
ALTER TABLE "extra_work" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "extra_work" ADD COLUMN "photo_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "extra_work" ADD COLUMN "found_by" uuid;--> statement-breakpoint
ALTER TABLE "extra_work" ADD COLUMN "corrections" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "extra_work" ADD COLUMN "ben_reason" text;--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_found_by_fk" FOREIGN KEY ("business_id","found_by") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "extra_work_open_key" ON "extra_work" USING btree ("business_id","job_id") WHERE "extra_work"."status" in ('pricing', 'checking', 'proposed', 'held');--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_kind_check" CHECK ("documents"."kind" in ('customer_photo', 'customer_video', 'before', 'after', 'signature', 'invoice_pdf', 'certificate', 'quote_pdf', 'call_recording', 'voice_note_transcript', 'receipt', 'price_photo', 'extra_work_photo', 'profile_photo', 'work_example', 'team_photo'));--> statement-breakpoint
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_kind_check" CHECK ("exceptions"."kind" in ('unassigned', 'outside_guardrails', 'found_work', 'complaint', 'refund', 'unallocated_payment', 'paid_without_date', 'receipt_to_check', 'message_unsent', 'call_to_reconcile', 'below_paid', 'payout_failed', 'escalation', 'payment_failed', 'anomaly', 'held'));--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_ben_reason_check" CHECK ("extra_work"."ben_reason" in ('no_price', 'checks', 'margin', 'corrected'));--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_priced_check" CHECK (("extra_work"."quote_version_id" is null) = ("extra_work"."line_key" is null) and ("extra_work"."quote_version_id" is not null or ("extra_work"."description" is not null and "extra_work"."status" in ('pricing', 'held', 'declined', 'withdrawn'))));--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_found_check" CHECK (("extra_work"."description" is null) = ("extra_work"."found_by" is null) and ("extra_work"."description" is not null or "extra_work"."status" not in ('pricing', 'checking')) and "extra_work"."corrections" between 0 and 1);--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_status_check" CHECK ("extra_work"."status" in ('pricing', 'checking', 'proposed', 'held', 'accepted', 'declined', 'withdrawn'));--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_approver_check" CHECK ("quote_versions"."approved_by" is null or "quote_versions"."approved_by" like 'party:%' or ("quote_versions"."approved_by" = 'agent:sku-auto-send' and coalesce("quote_versions"."pricing"->>'autoSend', 'false') = 'true') or ("quote_versions"."approved_by" = 'agent:picks' and coalesce("quote_versions"."pricing"->>'picksSend', 'false') = 'true') or ("quote_versions"."approved_by" = 'agent:extra-work' and coalesce("quote_versions"."pricing"->>'extraWork', 'false') = 'true'));--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_held_check" CHECK ("quote_versions"."status" <> 'held' or ("quote_versions"."envelope_check" = 'outside' and jsonb_array_length("quote_versions"."envelope_breaches") > 0) or coalesce(("quote_versions"."pricing"->'economics' is not null and "quote_versions"."pricing"->'marginCheckPassed' = 'false'::jsonb), false) or coalesce("quote_versions"."pricing"->>'foundWork' = 'true', false));