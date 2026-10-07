ALTER TABLE "exceptions" ALTER COLUMN "job_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "exceptions" ADD COLUMN "conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_conversation_fk" FOREIGN KEY ("business_id","conversation_id") REFERENCES "public"."conversations"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_about_check" CHECK ("exceptions"."job_id" is not null or "exceptions"."conversation_id" is not null);