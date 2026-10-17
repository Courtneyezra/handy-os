ALTER TABLE "turns" DROP CONSTRAINT "turns_status_check";--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "send_pending_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "delivery_receipts" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX "turns_pending_send_idx" ON "turns" USING btree ("business_id","send_pending_at","id") WHERE "turns"."status" = 'pending' and "turns"."direction" = 'outbound';--> statement-breakpoint
ALTER TABLE "turns" ADD CONSTRAINT "turns_status_check" CHECK ("turns"."status" in ('received', 'pending', 'sent', 'delivered', 'failed', 'unknown'));