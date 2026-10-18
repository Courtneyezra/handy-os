ALTER TABLE "decision_rationales" ALTER COLUMN "case_file_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "decision_rationales" ADD COLUMN "turn_id" uuid;--> statement-breakpoint
ALTER TABLE "decision_rationales" ADD CONSTRAINT "decision_rationales_turn_fk" FOREIGN KEY ("business_id","turn_id") REFERENCES "public"."turns"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "decision_rationales_turn_idx" ON "decision_rationales" USING btree ("business_id","turn_id");--> statement-breakpoint
ALTER TABLE "decision_rationales" ADD CONSTRAINT "decision_rationales_subject_check" CHECK (("decision_rationales"."case_file_id" is null) <> ("decision_rationales"."turn_id" is null));