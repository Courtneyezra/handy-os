ALTER TABLE "checkouts" DROP CONSTRAINT "checkouts_status_check";--> statement-breakpoint
ALTER TABLE "checkouts" DROP CONSTRAINT "checkouts_closed_check";--> statement-breakpoint
ALTER TABLE "ledger_entries" DROP CONSTRAINT "ledger_entries_kind_check";--> statement-breakpoint
ALTER TABLE "ledger_postings" DROP CONSTRAINT "ledger_postings_account_check";--> statement-breakpoint
ALTER TABLE "checkouts" ADD COLUMN "expires_at" timestamp with time zone NOT NULL;--> statement-breakpoint
ALTER TABLE "checkouts" ADD COLUMN "unallocated_entry_id" uuid;--> statement-breakpoint
ALTER TABLE "checkouts" ADD COLUMN "unallocated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_unallocated_entry_fk" FOREIGN KEY ("business_id","unallocated_entry_id") REFERENCES "public"."ledger_entries"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_unallocated_check" CHECK (("checkouts"."unallocated_at" is null) = ("checkouts"."unallocated_entry_id" is null) and ("checkouts"."unallocated_at" is null or "checkouts"."closed_at" is not null));--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_status_check" CHECK ("checkouts"."status" in ('open', 'paid', 'abandoned', 'failed', 'expired', 'superseded'));--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_closed_check" CHECK (("checkouts"."status" in ('abandoned', 'failed', 'expired', 'superseded')) = ("checkouts"."closed_at" is not null));--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_kind_check" CHECK ("ledger_entries"."kind" in ('customer_payment', 'unallocated_receipt', 'contractor_payout_due', 'contractor_payout_paid', 'provider_fee', 'provider_settlement', 'hmrc_payment', 'adjustment'));--> statement-breakpoint
ALTER TABLE "ledger_postings" ADD CONSTRAINT "ledger_postings_account_check" CHECK ("ledger_postings"."account" in ('provider_clearing', 'bank', 'vat_control', 'cis_control', 'contractor_payable', 'unallocated_receipts', 'owner_equity', 'sales', 'subcontract_labour', 'materials', 'irrecoverable_vat', 'payment_fees'));