ALTER TABLE "extra_work" DROP CONSTRAINT "extra_work_status_check";--> statement-breakpoint
ALTER TABLE "quote_versions" DROP CONSTRAINT "quote_versions_offered_check";--> statement-breakpoint
ALTER TABLE "extra_work" ADD CONSTRAINT "extra_work_status_check" CHECK ("extra_work"."status" in ('proposed', 'held', 'accepted', 'declined', 'withdrawn'));--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_offered_check" CHECK ("quote_versions"."status" <> 'offered' or "quote_versions"."approved_by" is not null);