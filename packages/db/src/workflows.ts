/**
 * The console's view of the durable workflows (TECHNICAL-DECISIONS.md 2): the DBOS workflows of this
 * business that are in flight, and those that finished in error recently. DBOS keeps them in the
 * `dbos` schema, outside row-level security; they are read only through `handy_workflow_runs`
 * (migrations/0112_workflow_runs.sql), which answers the workflows whose id names the business of
 * the transaction and nothing else. Read only: nothing here starts, resumes or cancels a workflow.
 */
import { sql } from 'drizzle-orm';
import { WORKFLOW_RUN_STATUSES } from '@handy-os/contracts';
import type { BusinessScope } from './client';

/** The statuses the view answers: in flight, or finished in error. */
export type WorkflowRunStatus = (typeof WORKFLOW_RUN_STATUSES)[number];

/** What a flow is waiting on: a message (`DBOS.recv`, until its deadline) or a timer (`DBOS.sleep`). */
export interface WorkflowWait {
  on: 'message' | 'sleep';
  until: Date;
}

export interface WorkflowRun {
  /** The DBOS workflow id, `<name>:<businessId>:<caseId>[:...]`. */
  workflowId: string;
  /** The registered workflow name, e.g. `case.lifecycle` or `lead.nudges`. */
  name: string;
  /** The case's id: the third part of the workflow id. */
  caseId: string;
  status: WorkflowRunStatus;
  /** The step it is on: the wait it is in, else the last step it recorded; null before its first. */
  step: string | null;
  /** How many steps, waits included, it has recorded. */
  stepsRecorded: number;
  waiting: WorkflowWait | null;
  startedAt: Date;
  updatedAt: Date;
  /** When it finished, for one that finished in error. */
  finishedAt: Date | null;
  /** How many times it has been started: 1 for a flow never recovered. */
  attempts: number;
  /** How many of its steps recorded an error. */
  stepErrors: number;
  /** The flow's own error, else its latest step error, in one line. */
  lastError: string | null;
}

/** DBOS's functions for its waits, as `operation_outputs.function_name` records them. */
const SLEEP = 'DBOS.sleep';
const RECV = 'DBOS.recv';
const ERROR_LENGTH = 300;

interface Row extends Record<string, unknown> {
  workflow_id: string;
  name: string | null;
  status: string;
  created_at_ms: unknown;
  updated_at_ms: unknown;
  completed_at_ms: unknown;
  recovery_attempts: unknown;
  error: string | null;
  steps_recorded: unknown;
  step_errors: unknown;
  last_step_error: string | null;
  last_named_step: string | null;
  last_function_id: number | null;
  last_function_name: string | null;
  last_completed_at_ms: unknown;
  sleep_until_ms: unknown;
  previous_recorded: boolean | null;
}

/** A bigint column, whichever driver read it (a string, a number or a bigint). */
const num = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(String(value));

/**
 * One line of a recorded error. DBOS stores an error serialized as JSON (`name`, `message`, stack),
 * by default inside its serializer's `{ json }` wrapper; the name and message are kept, never the
 * stack or any other field.
 */
export function errorLine(recorded: string | null): string | null {
  if (!recorded) return null;
  let line = recorded;
  try {
    let parsed: unknown = JSON.parse(recorded);
    // The default serializer wraps a value as `{ json, meta }`.
    if (parsed && typeof parsed === 'object' && 'json' in parsed) parsed = parsed.json;
    if (parsed && typeof parsed === 'object') {
      const { name, message } = parsed as { name?: unknown; message?: unknown };
      const text = typeof message === 'string' ? message : '';
      line =
        typeof name === 'string' && name
          ? text
            ? `${name}: ${text}`
            : name
          : text || 'An error with no message';
    } else if (typeof parsed === 'string') line = parsed;
  } catch {
    // Not JSON: the text as it is.
  }
  const first = line.split('\n', 1)[0]!.trim();
  return first.length > ERROR_LENGTH ? `${first.slice(0, ERROR_LENGTH - 1)}…` : first;
}

/**
 * The wait a pending flow is in, read from its latest recorded step. `DBOS.recv` with a deadline
 * reserves two step ids, the receive and then its timer, and records the timer (a `DBOS.sleep` row
 * holding the deadline, completed when it was recorded) before it waits; the receive's own row is
 * written only when a message or the deadline arrives. So a timer row whose receive is not yet
 * recorded is a receive still waiting. A plain `DBOS.sleep` records its row completed at its end.
 */
function waitOf(row: Row): WorkflowWait | null {
  if (row.status !== 'PENDING' || row.last_function_name !== SLEEP) return null;
  const until = num(row.sleep_until_ms);
  if (until === null) return null;
  if (num(row.last_completed_at_ms) === until) return { on: 'sleep', until: new Date(until) };
  return row.previous_recorded ? null : { on: 'message', until: new Date(until) };
}

/**
 * The workflows of this business in flight, and those that finished in error since
 * `finishedSince`, most recently changed first (at most 200).
 */
export async function listWorkflowRuns(
  scope: BusinessScope,
  options: { finishedSince: Date },
): Promise<WorkflowRun[]> {
  const result = await scope.tx.execute<Row>(
    sql`select * from handy_workflow_runs(${options.finishedSince.getTime()}::bigint)`,
  );
  const rows = (result as unknown as { rows: Row[] }).rows;
  return rows.flatMap((row) => {
    const [name, business, caseId] = row.workflow_id.split(':');
    // The function answers this business's ids only; a row that is not is never shown.
    if (business !== scope.businessId || !caseId) return [];
    const status = WORKFLOW_RUN_STATUSES.find((s) => s === row.status);
    if (!status) return [];
    const waiting = waitOf(row);
    const step = waiting ? (waiting.on === 'message' ? RECV : SLEEP) : row.last_named_step;
    return [
      {
        workflowId: row.workflow_id,
        name: row.name ?? name!,
        caseId,
        status,
        step,
        stepsRecorded: num(row.steps_recorded) ?? 0,
        waiting,
        startedAt: new Date(num(row.created_at_ms)!),
        updatedAt: new Date(num(row.updated_at_ms)!),
        finishedAt:
          status === 'ERROR' || status === 'MAX_RECOVERY_ATTEMPTS_EXCEEDED'
            ? new Date(num(row.completed_at_ms) ?? num(row.updated_at_ms)!)
            : null,
        attempts: num(row.recovery_attempts) ?? 0,
        stepErrors: num(row.step_errors) ?? 0,
        lastError: errorLine(row.error) ?? errorLine(row.last_step_error),
      },
    ];
  });
}
