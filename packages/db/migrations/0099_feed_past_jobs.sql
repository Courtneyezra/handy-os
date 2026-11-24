ALTER TABLE "feed_posts" DROP CONSTRAINT "feed_posts_kind_check";--> statement-breakpoint
ALTER TABLE "feed_posts" ADD COLUMN "source_ref" text;--> statement-breakpoint
ALTER TABLE "feed_posts" ADD CONSTRAINT "feed_posts_source_ref_key" UNIQUE("business_id","source_ref");--> statement-breakpoint
ALTER TABLE "feed_posts" ADD CONSTRAINT "feed_posts_source_ref_check" CHECK (("feed_posts"."kind" = 'past') = ("feed_posts"."source_ref" is not null));--> statement-breakpoint
ALTER TABLE "feed_posts" ADD CONSTRAINT "feed_posts_kind_check" CHECK ("feed_posts"."kind" in ('job', 'tip', 'staged', 'past'));