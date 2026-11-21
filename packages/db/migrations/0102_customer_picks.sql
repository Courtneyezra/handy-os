CREATE TABLE "job_claims" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"status" text NOT NULL,
	"day" date NOT NULL,
	"slot" text NOT NULL,
	"minutes" integer NOT NULL,
	"checkout_id" uuid,
	"urgent" boolean DEFAULT false NOT NULL,
	"opened_at" timestamp with time zone,
	"contractor_party_id" uuid,
	"claimed_at" timestamp with time zone,
	"booking_id" uuid,
	"dropped_at" timestamp with time zone,
	"bars_until" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_claims_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "job_claims_status_check" CHECK ("job_claims"."status" in ('awaiting_payment', 'open', 'claimed', 'dropped', 'cancelled')),
	CONSTRAINT "job_claims_slot_check" CHECK ("job_claims"."slot" in ('am', 'pm', 'full_day')),
	CONSTRAINT "job_claims_minutes_check" CHECK ("job_claims"."minutes" > 0),
	CONSTRAINT "job_claims_opened_check" CHECK ("job_claims"."status" = 'awaiting_payment' or "job_claims"."status" = 'cancelled' or "job_claims"."opened_at" is not null),
	CONSTRAINT "job_claims_holder_check" CHECK (("job_claims"."contractor_party_id" is null) = ("job_claims"."claimed_at" is null) and ("job_claims"."contractor_party_id" is null) = ("job_claims"."booking_id" is null) and ("job_claims"."status" not in ('claimed', 'dropped') or "job_claims"."contractor_party_id" is not null)),
	CONSTRAINT "job_claims_dropped_check" CHECK (("job_claims"."status" = 'dropped') = ("job_claims"."dropped_at" is not null) and ("job_claims"."bars_until" is null or "job_claims"."dropped_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "job_offers" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"contractor_party_id" uuid NOT NULL,
	"quote_version_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"price_pence" integer NOT NULL,
	"pay_pence" integer NOT NULL,
	"handy_price_pence" integer NOT NULL,
	"day" date NOT NULL,
	"slot" text NOT NULL,
	"extra" text NOT NULL,
	"status" text DEFAULT 'standing' NOT NULL,
	"outcome" text,
	"won_by_offer_id" uuid,
	"made_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "job_offers_business_id_id_pk" PRIMARY KEY("business_id","id"),
	CONSTRAINT "job_offers_status_check" CHECK ("job_offers"."status" in ('standing', 'won', 'not_picked', 'lapsed')),
	CONSTRAINT "job_offers_outcome_check" CHECK ("job_offers"."outcome" in ('won', 'sooner_date', 'price', 'rating', 'lapsed')),
	CONSTRAINT "job_offers_slot_check" CHECK ("job_offers"."slot" in ('am', 'pm', 'full_day')),
	CONSTRAINT "job_offers_price_check" CHECK ("job_offers"."price_pence" > 0 and "job_offers"."pay_pence" >= 0 and "job_offers"."handy_price_pence" > 0),
	CONSTRAINT "job_offers_expiry_check" CHECK ("job_offers"."expires_at" > "job_offers"."made_at"),
	CONSTRAINT "job_offers_extra_check" CHECK (char_length("job_offers"."extra") between 1 and 120),
	CONSTRAINT "job_offers_closed_check" CHECK (("job_offers"."status" = 'standing') = ("job_offers"."outcome" is null) and ("job_offers"."status" = 'standing') = ("job_offers"."closed_at" is null) and ("job_offers"."status" <> 'won' or "job_offers"."outcome" = 'won') and ("job_offers"."status" <> 'lapsed' or "job_offers"."outcome" = 'lapsed') and ("job_offers"."status" <> 'not_picked' or "job_offers"."outcome" in ('sooner_date', 'price', 'rating')))
);
--> statement-breakpoint
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_released_reason_check";--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_subject_table_check";--> statement-breakpoint
DROP INDEX "bookings_live_job_key";--> statement-breakpoint
ALTER TABLE "checkouts" ALTER COLUMN "booking_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "offer_hold" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "contractor_profiles" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contractor_profiles" ADD COLUMN "insured_until" date;--> statement-breakpoint
ALTER TABLE "job_claims" ADD CONSTRAINT "job_claims_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_claims" ADD CONSTRAINT "job_claims_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_claims" ADD CONSTRAINT "job_claims_checkout_fk" FOREIGN KEY ("business_id","checkout_id") REFERENCES "public"."checkouts"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_claims" ADD CONSTRAINT "job_claims_contractor_fk" FOREIGN KEY ("business_id","contractor_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_claims" ADD CONSTRAINT "job_claims_booking_fk" FOREIGN KEY ("business_id","booking_id") REFERENCES "public"."bookings"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_offers" ADD CONSTRAINT "job_offers_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_offers" ADD CONSTRAINT "job_offers_job_fk" FOREIGN KEY ("business_id","job_id") REFERENCES "public"."jobs"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_offers" ADD CONSTRAINT "job_offers_contractor_fk" FOREIGN KEY ("business_id","contractor_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_offers" ADD CONSTRAINT "job_offers_version_fk" FOREIGN KEY ("business_id","quote_version_id") REFERENCES "public"."quote_versions"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_offers" ADD CONSTRAINT "job_offers_booking_fk" FOREIGN KEY ("business_id","booking_id") REFERENCES "public"."bookings"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_offers" ADD CONSTRAINT "job_offers_won_by_fk" FOREIGN KEY ("business_id","won_by_offer_id") REFERENCES "public"."job_offers"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_claims_live_key" ON "job_claims" USING btree ("business_id","job_id") WHERE "job_claims"."status" in ('awaiting_payment', 'open', 'claimed');--> statement-breakpoint
CREATE INDEX "job_claims_contractor_idx" ON "job_claims" USING btree ("business_id","contractor_party_id","bars_until");--> statement-breakpoint
CREATE UNIQUE INDEX "job_offers_standing_key" ON "job_offers" USING btree ("business_id","job_id","contractor_party_id") WHERE "job_offers"."status" = 'standing';--> statement-breakpoint
CREATE INDEX "job_offers_contractor_idx" ON "job_offers" USING btree ("business_id","contractor_party_id","made_at");--> statement-breakpoint
CREATE UNIQUE INDEX "bookings_live_job_key" ON "bookings" USING btree ("business_id","job_id") WHERE "bookings"."status" in ('held', 'confirmed') and "bookings"."change_of_booking_id" is null and not "bookings"."offer_hold";--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_offer_hold_check" CHECK (not "bookings"."offer_hold" or ("bookings"."status" <> 'confirmed' and "bookings"."change_of_booking_id" is null));--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_released_reason_check" CHECK ("bookings"."released_reason" in ('replaced', 'payment_failed', 'slot_taken', 'offer_not_picked', 'offer_lapsed', 'claim_dropped'));--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_subject_table_check" CHECK ("events"."subject_table" in ('businesses', 'parties', 'party_identifiers', 'memberships', 'role_assignments', 'login_identities', 'properties', 'objectives', 'jobs', 'tasks', 'task_dependencies', 'offers', 'assignments', 'contractor_profiles', 'contractor_rate_cards', 'availability_patterns', 'availability_exceptions', 'blocked_dates', 'settings', 'travel_times', 'consents', 'documents', 'conversations', 'turns', 'case_files', 'exceptions', 'sender_identities', 'calls', 'bridge_calls', 'ledger_entries', 'ledger_postings', 'invoices', 'payments', 'payouts', 'payout_runs', 'payout_recipients', 'cis_verifications', 'cis_statements', 'contractor_tax_profiles', 'self_billing_agreements', 'contractor_agreements', 'skus', 'quotes', 'quote_versions', 'quote_lines', 'quote_line_materials', 'quote_links', 'quote_price_locks', 'bookings', 'checkouts', 'job_completions', 'extra_work', 'estimate_adjustments', 'erasure_requests', 'decision_rationales', 'state_config', 'masked_sessions', 'material_imports', 'knowledge_base_entries', 'knowledge_base_versions', 'setting_versions', 'setting_proposals', 'feed_posts', 'feed_guesses', 'feed_reactions', 'feed_comments', 'job_offers', 'job_claims'));