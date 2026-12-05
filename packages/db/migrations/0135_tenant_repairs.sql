ALTER TABLE "jobs" ADD COLUMN "tenant_party_id" uuid;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "tenant_days" jsonb;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_tenant_party_fk" FOREIGN KEY ("business_id","tenant_party_id") REFERENCES "public"."parties"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jobs_tenant_idx" ON "jobs" USING btree ("business_id","tenant_party_id");