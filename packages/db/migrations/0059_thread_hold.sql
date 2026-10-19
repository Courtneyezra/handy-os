ALTER TABLE "conversations" ADD COLUMN "human_holds_thread" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "thread_held_by" text;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_thread_held_by_check" CHECK ("conversations"."thread_held_by" ~ '^(party:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent:[a-z][a-z0-9_.-]{0,62}|system:[a-z][a-z0-9_.-]{0,62})$');--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_thread_hold_check" CHECK ("conversations"."human_holds_thread" = ("conversations"."thread_held_by" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "conversations" DISABLE TRIGGER require_event;
--> statement-breakpoint
UPDATE "conversations" AS c
SET "human_holds_thread" = true,
    "thread_held_by" = COALESCE((
      SELECT e.actor FROM events e
      WHERE e.business_id = c.business_id AND e.subject_id = c.id
        AND e.subject_table = 'conversations' AND e.type = 'conversation.control_changed'
      ORDER BY e.seq DESC LIMIT 1
    ), 'system:thread_hold_migration')
WHERE c.control = 'human';
--> statement-breakpoint
ALTER TABLE "conversations" ENABLE TRIGGER require_event;
