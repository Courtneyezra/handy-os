/**
 * `case.lifecycle`: the first durable workflow (TECHNICAL-DECISIONS.md 2), wrapping the existing
 * transactional write of a case's stage as its steps. One workflow per case, its id the case's own
 * with the `reject` reuse policy, so a second start for the same case is refused rather than run
 * twice. Each move is a step: the row and its `job.stage_changed` event in one transaction through
 * the one stage writer, checkpointed when it commits, so a worker that dies between steps resumes
 * at the next one and the move already made is not made again.
 *
 * After its moves the workflow may wait for one more, sent by `signalCaseStage`, with a timeout
 * always (decision 4): a case nobody signals ends the workflow rather than holding a slot forever.
 * Nudges, offers with expiry and the longer waits of later work packages take this shape.
 */
import { DBOS, type WorkflowHandle } from '@dbos-inc/dbos-sdk';
import type { Actor, JobStage } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import { transitionJobStage, type TransitionResult } from '@handy-os/desk';

export const CASE_LIFECYCLE = 'case.lifecycle';
export const CASE_STAGE_TOPIC = 'case.stage';

export interface CaseMove {
  to: JobStage;
  /** What justified it, `<kind>:<id>`. */
  evidence: string;
}

export interface CaseLifecycleInput {
  businessId: string;
  jobId: string;
  by: Actor;
  /** The moves to make, in order, each a step. */
  moves: CaseMove[];
  /** Wait this long, in seconds, for one more move to be signalled; absent, do not wait. */
  awaitSignalSeconds?: number;
}

export interface CaseLifecycleResult {
  jobId: string;
  /** Every move made, in order; a move to the stage the job already had is listed as not moved. */
  moved: TransitionResult[];
  /** The signalled move, when one came in time. */
  signalled: CaseMove | null;
}

export interface CaseLifecycleDeps {
  db: Database;
  /**
   * Called inside each step, before its write, with the step's name: so it runs only when the step
   * itself runs, never on the replay of a step already checkpointed. Tests use it to stop a worker
   * inside a step; production leaves it unset.
   */
  onStep?: (name: string) => Promise<void>;
}

/** The workflow id of a case: one per job, so the second start for a job is the same workflow. */
export const caseWorkflowId = (businessId: string, jobId: string): string =>
  `${CASE_LIFECYCLE}:${businessId}:${jobId}`;

export interface CaseLifecycle {
  /** Start the workflow for a case. A second start for the same case throws, by the `reject` policy. */
  start(input: CaseLifecycleInput): Promise<WorkflowHandle<CaseLifecycleResult>>;
  /** The workflow's handle, for its status or result. */
  handle(businessId: string, jobId: string): WorkflowHandle<CaseLifecycleResult>;
  /** Signal one more move to a waiting workflow. */
  signal(businessId: string, jobId: string, move: CaseMove, idempotencyKey: string): Promise<void>;
}

/**
 * Register the workflow with the runtime. Register once per process, before `launchDbos`; the
 * registration survives a shutdown and relaunch, which is what recovery needs.
 */
export function registerCaseLifecycle(deps: CaseLifecycleDeps): CaseLifecycle {
  const moveStep = async (input: CaseLifecycleInput, move: CaseMove): Promise<TransitionResult> => {
    await deps.onStep?.(`transition:${move.to}`);
    return withBusiness(deps.db, { businessId: input.businessId }, (scope) =>
      transitionJobStage(scope, { jobId: input.jobId, to: move.to, by: input.by, evidence: move.evidence }),
    );
  };

  const workflow = DBOS.registerWorkflow(
    async (input: CaseLifecycleInput): Promise<CaseLifecycleResult> => {
      const moved: TransitionResult[] = [];
      for (const move of input.moves)
        moved.push(await DBOS.runStep(() => moveStep(input, move), { name: `transition:${move.to}` }));
      let signalled: CaseMove | null = null;
      if (input.awaitSignalSeconds && input.awaitSignalSeconds > 0) {
        // Always with a timeout (decision 4): a case nobody signals ends here.
        const next = await DBOS.recv<CaseMove>(CASE_STAGE_TOPIC, {
          timeoutSeconds: input.awaitSignalSeconds,
        });
        if (next) {
          moved.push(await DBOS.runStep(() => moveStep(input, next), { name: `transition:${next.to}` }));
          signalled = next;
        }
      }
      return { jobId: input.jobId, moved, signalled };
    },
    { name: CASE_LIFECYCLE },
  );

  return {
    start: (input) =>
      DBOS.startWorkflow(workflow, {
        workflowID: caseWorkflowId(input.businessId, input.jobId),
        workflowIDReusePolicy: 'reject',
      })(input),
    handle: (businessId, jobId) =>
      DBOS.retrieveWorkflow<CaseLifecycleResult>(caseWorkflowId(businessId, jobId)),
    signal: (businessId, jobId, move, idempotencyKey) =>
      DBOS.send(caseWorkflowId(businessId, jobId), move, CASE_STAGE_TOPIC, idempotencyKey),
  };
}
