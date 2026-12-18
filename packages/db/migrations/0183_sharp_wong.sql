ALTER TABLE "login_identities" ADD COLUMN "invite_role" text;--> statement-breakpoint
ALTER TABLE "login_identities" ADD COLUMN "invite_contact" text;--> statement-breakpoint
ALTER TABLE "login_identities" ADD CONSTRAINT "login_identities_invite_role_check" CHECK ("login_identities"."invite_role" is null or "login_identities"."invite_role" in ('owner', 'admin', 'operator'));