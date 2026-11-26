/**
 * The console's running flows: the durable workflows of this business in flight, and those that
 * finished in error inside the window (TECHNICAL-DECISIONS.md 2). Read through the business scope,
 * whose database function answers only the workflows whose id names this business; nothing here
 * starts, resumes or cancels a workflow.
 */
import type { WorkflowRunsView } from '@handy-os/contracts';
import { listWorkflowRuns, type BusinessScope } from '@handy-os/db';

/** How far back a flow that finished in error is still listed. */
export const WORKFLOW_ERROR_WINDOW_HOURS = 72;

/** What the case id of each workflow names. */
const CASE_KINDS: Record<string, 'job' | 'case_file'> = {
  'case.lifecycle': 'job',
  'lead.nudges': 'case_file',
};

export async function workflowRuns(scope: BusinessScope, now: Date): Promise<WorkflowRunsView> {
  const finishedSince = new Date(now.getTime() - WORKFLOW_ERROR_WINDOW_HOURS * 3_600_000);
  const runs = await listWorkflowRuns(scope, { finishedSince });
  return {
    windowHours: WORKFLOW_ERROR_WINDOW_HOURS,
    flows: runs.map((run) => ({
      workflowId: run.workflowId,
      name: run.name,
      caseKind: CASE_KINDS[run.name] ?? null,
      caseId: run.caseId,
      status: run.status,
      step: run.step,
      stepsRecorded: run.stepsRecorded,
      waiting: run.waiting ? { on: run.waiting.on, until: run.waiting.until.toISOString() } : null,
      startedAt: run.startedAt.toISOString(),
      updatedAt: run.updatedAt.toISOString(),
      finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
      attempts: run.attempts,
      stepErrors: run.stepErrors,
      lastError: run.lastError,
    })),
  };
}
