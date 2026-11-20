CREATE TABLE "feed_comments" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feed_comments_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "feed_comments_body_check" CHECK (length("feed_comments"."body") between 1 and 500)
);
--> statement-breakpoint
CREATE TABLE "feed_guesses" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"part" integer NOT NULL,
	"party_id" uuid NOT NULL,
	"minutes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feed_guesses_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "feed_guesses_one_key" UNIQUE("business_id","post_id","part","party_id"),
	CONSTRAINT "feed_guesses_part_check" CHECK ("feed_guesses"."part" >= 0),
	CONSTRAINT "feed_guesses_minutes_check" CHECK ("feed_guesses"."minutes" > 0)
);
--> statement-breakpoint
CREATE TABLE "feed_posts" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"job_id" uuid,
	"customer_party_id" uuid,
	"done_by_party_id" uuid,
	"title" text NOT NULL,
	"body" text,
	"district" text,
	"parts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"media" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"actual_minutes" integer,
	"status" text DEFAULT 'live' NOT NULL,
	"taken_down_reason" text,
	"taken_down_by" text,
	"taken_down_at" timestamp with time zone,
	"redacted_at" timestamp with time zone,
	"posted_by" text NOT NULL,
	"posted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feed_posts_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "feed_posts_job_key" UNIQUE("business_id","job_id"),
	CONSTRAINT "feed_posts_kind_check" CHECK ("feed_posts"."kind" in ('job', 'tip', 'staged')),
	CONSTRAINT "feed_posts_status_check" CHECK ("feed_posts"."status" in ('live', 'taken_down')),
	CONSTRAINT "feed_posts_taken_down_reason_check" CHECK ("feed_posts"."taken_down_reason" in ('desk', 'erasure')),
	CONSTRAINT "feed_posts_posted_by_check" CHECK ("feed_posts"."posted_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "feed_posts_taken_down_by_check" CHECK ("feed_posts"."taken_down_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$'),
	CONSTRAINT "feed_posts_parts_check" CHECK (jsonb_typeof("feed_posts"."parts") = 'array'),
	CONSTRAINT "feed_posts_media_check" CHECK (jsonb_typeof("feed_posts"."media") = 'array'),
	CONSTRAINT "feed_posts_actual_check" CHECK ("feed_posts"."actual_minutes" is null or "feed_posts"."actual_minutes" > 0),
	CONSTRAINT "feed_posts_kind_shape_check" CHECK (("feed_posts"."kind" = 'job') = ("feed_posts"."job_id" is not null) and ("feed_posts"."kind" = 'job') = ("feed_posts"."customer_party_id" is not null) and ("feed_posts"."kind" = 'tip') = ("feed_posts"."actual_minutes" is null)),
	CONSTRAINT "feed_posts_taken_down_check" CHECK (("feed_posts"."status" = 'taken_down') = ("feed_posts"."taken_down_reason" is not null) and ("feed_posts"."taken_down_reason" is null) = ("feed_posts"."taken_down_at" is null) and ("feed_posts"."taken_down_reason" is null) = ("feed_posts"."taken_down_by" is null))
);
--> statement-breakpoint
CREATE TABLE "feed_reactions" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"kind" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feed_reactions_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "feed_reactions_one_key" UNIQUE("business_id","post_id","party_id"),
	CONSTRAINT "feed_reactions_kind_check" CHECK ("feed_reactions"."kind" in ('laugh', 'cowboy', 'bullseye'))
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
ALTER TABLE "feed_comments" ADD CONSTRAINT "feed_comments_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_comments" ADD CONSTRAINT "feed_comments_post_fk" FOREIGN KEY ("business_id","post_id") REFERENCES "public"."feed_posts"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_comments" ADD CONSTRAINT "feed_comments_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_guesses" ADD CONSTRAINT "feed_guesses_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_guesses" ADD CONSTRAINT "feed_guesses_post_fk" FOREIGN KEY ("business_id","post_id") REFERENCES "public"."feed_posts"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_guesses" ADD CONSTRAINT "feed_guesses_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_posts" ADD CONSTRAINT "feed_posts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_posts" ADD CONSTRAINT "feed_posts_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_posts" ADD CONSTRAINT "feed_posts_customer_fk" FOREIGN KEY ("business_id","customer_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_posts" ADD CONSTRAINT "feed_posts_done_by_fk" FOREIGN KEY ("business_id","done_by_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_reactions" ADD CONSTRAINT "feed_reactions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_reactions" ADD CONSTRAINT "feed_reactions_post_fk" FOREIGN KEY ("business_id","post_id") REFERENCES "public"."feed_posts"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_reactions" ADD CONSTRAINT "feed_reactions_party_fk" FOREIGN KEY ("business_id","party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feed_comments_post_idx" ON "feed_comments" USING btree ("business_id","post_id","created_at");--> statement-breakpoint
CREATE INDEX "feed_posts_feed_idx" ON "feed_posts" USING btree ("business_id","posted_at");--> statement-breakpoint
CREATE INDEX "feed_posts_customer_idx" ON "feed_posts" USING btree ("business_id","customer_party_id");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments'));