-- The desk's read of the durable workflows (apps/worker/src/dbos, TECHNICAL-DECISIONS.md 2). Written
-- by hand. DBOS keeps its state in the `dbos` schema of this database, owned by the login that runs
-- the worker and these migrations; its tables have no business column and no row-level security,
-- so handy_app is given no privilege on them. This function is the one way in: it runs as its owner,
-- reads only, and answers only the workflows whose id names the business of the current transaction
-- (`<name>:<businessId>:<caseId>[:...]`, the shape every workflow id of the worker has), so a
-- business sees its own flows and nobody else's, exactly as row-level security would give it.
--
-- It answers ids, state, step names and the deadline of a wait. Never a workflow's inputs, its
-- output, a step's output or a message: those can carry what a person wrote.
--
-- In flight is PENDING, ENQUEUED or DELAYED; a flow that finished in error (ERROR, or
-- MAX_RECOVERY_ATTEMPTS_EXCEEDED) is included when it last changed at or after `finished_since_ms`.
-- With no business named, or before the worker has created the `dbos` schema, it answers nothing.
CREATE OR REPLACE FUNCTION handy_workflow_runs(finished_since_ms bigint)
RETURNS TABLE (
  workflow_id text,
  name text,
  status text,
  created_at_ms bigint,
  updated_at_ms bigint,
  completed_at_ms bigint,
  recovery_attempts bigint,
  error text,
  steps_recorded bigint,
  step_errors bigint,
  last_step_error text,
  last_named_step text,
  last_function_id integer,
  last_function_name text,
  last_completed_at_ms bigint,
  sleep_until_ms bigint,
  previous_recorded boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  business uuid := nullif(current_setting('app.business_id', true), '')::uuid;
BEGIN
  IF business IS NULL OR to_regclass('dbos.workflow_status') IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT
    w.workflow_uuid,
    w.name,
    w.status,
    w.created_at,
    w.updated_at,
    w.completed_at,
    coalesce(w.recovery_attempts, 0),
    w.error,
    coalesce(counted.steps, 0),
    coalesce(counted.errors, 0),
    failed.error,
    named.function_name,
    last.function_id,
    last.function_name,
    last.completed_at_epoch_ms,
    -- A wait's deadline is the one output read: a `DBOS.sleep` row holds its end, epoch ms.
    CASE
      WHEN last.function_name = 'DBOS.sleep' AND last.output ~ '^[0-9]+$' THEN last.output::bigint
    END,
    EXISTS (
      SELECT 1 FROM dbos.operation_outputs p
      WHERE p.workflow_uuid = w.workflow_uuid AND p.function_id = last.function_id - 1
    )
  FROM dbos.workflow_status w
  LEFT JOIN LATERAL (
    SELECT count(*) AS steps, count(*) FILTER (WHERE o.error IS NOT NULL) AS errors
    FROM dbos.operation_outputs o
    WHERE o.workflow_uuid = w.workflow_uuid
  ) counted ON true
  LEFT JOIN LATERAL (
    SELECT o.error FROM dbos.operation_outputs o
    WHERE o.workflow_uuid = w.workflow_uuid AND o.error IS NOT NULL
    ORDER BY o.function_id DESC LIMIT 1
  ) failed ON true
  LEFT JOIN LATERAL (
    SELECT o.function_name FROM dbos.operation_outputs o
    WHERE o.workflow_uuid = w.workflow_uuid AND o.function_name <> 'DBOS.sleep'
    ORDER BY o.function_id DESC LIMIT 1
  ) named ON true
  LEFT JOIN LATERAL (
    SELECT o.function_id, o.function_name, o.output, o.completed_at_epoch_ms
    FROM dbos.operation_outputs o
    WHERE o.workflow_uuid = w.workflow_uuid
    ORDER BY o.function_id DESC LIMIT 1
  ) last ON true
  WHERE split_part(w.workflow_uuid, ':', 2) = business::text
    AND (
      w.status IN ('PENDING', 'ENQUEUED', 'DELAYED')
      OR (w.status IN ('ERROR', 'MAX_RECOVERY_ATTEMPTS_EXCEEDED') AND w.updated_at >= finished_since_ms)
    )
  ORDER BY w.updated_at DESC, w.workflow_uuid
  LIMIT 200;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION handy_workflow_runs(bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION handy_workflow_runs(bigint) TO handy_app;
