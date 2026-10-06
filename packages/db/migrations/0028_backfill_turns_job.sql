-- A turn recorded before it had its own job takes the job its conversation was linked to.
UPDATE "turns" AS t
SET "job_id" = c."job_id"
FROM "conversations" AS c
WHERE t."business_id" = c."business_id"
  AND t."conversation_id" = c."id"
  AND c."job_id" IS NOT NULL
  AND t."job_id" IS NULL;
