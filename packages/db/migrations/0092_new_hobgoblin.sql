ALTER TABLE "contractor_profiles" DROP CONSTRAINT "contractor_profiles_photo_check";--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "documents_kind_check";--> statement-breakpoint
ALTER TABLE "contractor_profiles" DROP COLUMN "photo_url";--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_kind_check" CHECK ("documents"."kind" in ('customer_photo', 'customer_video', 'before', 'after', 'signature', 'invoice_pdf', 'certificate', 'quote_pdf', 'call_recording', 'voice_note_transcript', 'receipt', 'price_photo', 'profile_photo', 'work_example'));