ALTER TABLE "contractor_profiles" ADD COLUMN "base_postcode" text;--> statement-breakpoint
ALTER TABLE "login_identities" ADD COLUMN "invite_token_hash" text;--> statement-breakpoint
CREATE UNIQUE INDEX "login_identities_invite_token_key" ON "login_identities" USING btree ("business_id","invite_token_hash");