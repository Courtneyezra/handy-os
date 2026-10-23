ALTER TABLE "material_imports" DROP CONSTRAINT "material_imports_outcome_check";--> statement-breakpoint
ALTER TABLE "material_imports" DROP CONSTRAINT "material_imports_counts_check";--> statement-breakpoint
ALTER TABLE "material_imports" ALTER COLUMN "finished_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "material_imports" ADD COLUMN "run_key" text;--> statement-breakpoint
ALTER TABLE "material_imports" ADD COLUMN "step" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "material_imports" ADD COLUMN "source_run_id" text;--> statement-breakpoint
ALTER TABLE "material_imports" ADD COLUMN "source_dataset_id" text;--> statement-breakpoint
ALTER TABLE "material_imports" ADD COLUMN "items_read" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "skus" ADD COLUMN "image_url" text;--> statement-breakpoint
ALTER TABLE "material_imports" ADD CONSTRAINT "material_imports_run_key" UNIQUE("business_id","run_key");--> statement-breakpoint
ALTER TABLE "material_imports" ADD CONSTRAINT "material_imports_running_check" CHECK (("material_imports"."outcome" = 'running') = ("material_imports"."finished_at" is null));--> statement-breakpoint
ALTER TABLE "material_imports" ADD CONSTRAINT "material_imports_outcome_check" CHECK ("material_imports"."outcome" in ('running', 'completed', 'failed'));--> statement-breakpoint
ALTER TABLE "material_imports" ADD CONSTRAINT "material_imports_counts_check" CHECK ("material_imports"."added" >= 0 and "material_imports"."priced" >= 0 and "material_imports"."skipped" >= 0 and "material_imports"."step" >= 0 and "material_imports"."items_read" >= 0 and "material_imports"."finished_at" >= "material_imports"."started_at");