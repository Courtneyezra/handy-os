ALTER TABLE "payouts" DROP CONSTRAINT "payouts_amounts_check";--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN "vat_rate_bps" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN "issuer" jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN "subcontractor" jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_amounts_check" CHECK ("payouts"."labour_pence" >= 0 and "payouts"."materials_pence" >= 0 and "payouts"."cis_deduction_bps" >= 0 and "payouts"."cis_deduction_pence" >= 0 and "payouts"."vat_pence" >= 0 and "payouts"."reverse_charge_vat_pence" >= 0 and "payouts"."net_pence" >= 0 and "payouts"."vat_rate_bps" >= 0);