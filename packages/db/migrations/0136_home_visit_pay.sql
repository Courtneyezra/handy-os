ALTER TABLE "exceptions" DROP CONSTRAINT "exceptions_about_check";--> statement-breakpoint
ALTER TABLE "payouts" ALTER COLUMN "job_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "exceptions" ADD COLUMN "home_visit_id" uuid;--> statement-breakpoint
ALTER TABLE "home_visits" ADD COLUMN "pay_pence" integer;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN "home_visit_id" uuid;--> statement-breakpoint
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_home_visit_fk" FOREIGN KEY ("business_id","home_visit_id") REFERENCES "public"."home_visits"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_home_visit_fk" FOREIGN KEY ("business_id","home_visit_id") REFERENCES "public"."home_visits"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_home_visit_key" UNIQUE("business_id","home_visit_id");--> statement-breakpoint
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_about_check" CHECK ("exceptions"."job_id" is not null or "exceptions"."conversation_id" is not null or "exceptions"."home_visit_id" is not null);--> statement-breakpoint
ALTER TABLE "home_visits" ADD CONSTRAINT "home_visits_pay_check" CHECK ("home_visits"."pay_pence" is null or ("home_visits"."status" = 'done' and "home_visits"."pay_pence" > 0));--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_about_check" CHECK (("payouts"."job_id" is null) <> ("payouts"."home_visit_id" is null));