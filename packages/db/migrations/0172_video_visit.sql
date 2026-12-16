ALTER TABLE "documents" DROP CONSTRAINT "documents_kind_check";--> statement-breakpoint
ALTER TABLE "home_visit_checks" ADD COLUMN "video_id" uuid;--> statement-breakpoint
ALTER TABLE "home_visit_checks" ADD COLUMN "draft" jsonb;--> statement-breakpoint
ALTER TABLE "home_visit_checks" ADD COLUMN "draft_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "home_visits" ADD COLUMN "upkeep_score" integer;--> statement-breakpoint
ALTER TABLE "home_visit_checks" ADD CONSTRAINT "home_visit_checks_video_fk" FOREIGN KEY ("business_id","video_id") REFERENCES "public"."documents"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_kind_check" CHECK ("documents"."kind" in ('customer_photo', 'customer_video', 'before', 'after', 'signature', 'invoice_pdf', 'certificate', 'quote_pdf', 'call_recording', 'voice_note_transcript', 'receipt', 'price_photo', 'extra_work_photo', 'extra_work_video', 'profile_photo', 'work_example', 'team_photo', 'visit_photo', 'home_item_photo', 'email_attachment', 'gas_safe_card', 'visit_video'));--> statement-breakpoint
ALTER TABLE "home_visits" ADD CONSTRAINT "home_visits_upkeep_check" CHECK ("home_visits"."upkeep_score" is null or "home_visits"."upkeep_score" between 1 and 5);