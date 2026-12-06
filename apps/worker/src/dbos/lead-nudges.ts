/**
 * `lead.nudges`: the nudge schedule of a lead case as a durable workflow (WORK-PACKAGES.md WP3;
 * TECHNICAL-DECISIONS.md decisions 2 and 4). After the lead agent sends a message that waits on the
 * customer, the schedule of the case's state runs: each nudge waits its time in `DBOS.recv`, so a
 * reply, a closed case or a human taking the thread arrives as a message and stops it, and a worker
 * that restarts in the middle of a wait resumes it at the same deadline instead of starting the
 * clock again.
 *
 * One workflow per agent message, its id the case's and the message's, with the `reject` reuse
 * policy: the same message cannot start two schedules, and a later message starts its own. The
 * nudge itself, a lead turn with trigger `nudge`, runs in `due`, inside a step: the model is called
 * there, never in the workflow body, and a nudge whose step was checkpointed is not sent again.
 */
import { DBOS, Error as DBOSErrors, type WorkflowHandle } from '@dbos-inc/dbos-sdk';
import type { LeadNudge } from '@handy-os/contracts';
import { SOCIABLE_HOURS, isWithinClock, ukParts, type WorkingClock } from '@handy-os/desk';

export const LEAD_NUDGES = 'lead.nudges';

/** What stops a schedule: the customer replied, the case closed, or a person holds the thread. */
export const LEAD_NUDGE_STOPS = ['reply', 'closed', 'held'] as const;
export type LeadNudgeStop = (typeof LEAD_NUDGE_STOPS)[number];

/** The topic the stop is sent on. */
const STOP_TOPIC = 'reply';

export interface LeadNudgesInput {
  businessId: string;
  caseFileId: string;
  /** The agent's turn that waits on the customer: the schedule is this message's. */
  fromTurnId: string;
  /** When that message went, ISO 8601: the first nudge is counted from here. */
  sentAt: string;
  /** The state's schedule, in order; each one counted from the one before. */
  nudges: LeadNudge[];
  afterNudge?: number;
}

export type LeadNudgesResult =
  /** A stop arrived before nudge `after + 1` was due; `after` nudges had run. */
  | { outcome: 'cancelled'; reason: LeadNudgeStop; after: number }
  /** `due` declined nudge `at`, so the rest of the schedule is not run either. */
  | { outcome: 'skipped'; at: number }
  | { outcome: 'finished'; sent: number };

export interface LeadNudgeDue {
  businessId: string;
  caseFileId: string;
  fromTurnId: string;
  /** Which nudge of the schedule, from 1. */
  nudge: number;
  workingHoursOnly: boolean;
}

export type LeadNudgeResult = 'sent' | 'skipped' | { deferUntil: number };

export interface LeadNudgesDeps {
  /**
   * Run one nudge: the lead turn with trigger `nudge`. Runs inside a step, so a nudge checkpointed
   * as done is not run again on recovery. `skipped` when the turn decided not to nudge (the case
   * moved on in a way no stop reported), which ends the schedule.
   */
  due: (input: LeadNudgeDue) => Promise<LeadNudgeResult>;
  now?: () => Date;
  /** The length of a minute in milliseconds: 60 000, and a few in tests. */
  minuteMs?: number;
  /**
   * Milliseconds from `from` until a nudge `minutes` long is due. By default plain minutes, or
   * minutes counted in sociable hours when the nudge is working hours only (`workingHoursDelayMs`),
   * either scaled by `minuteMs`. Must be pure: the workflow body calls it again on every replay.
   */
  workingDelay?: (from: Date, minutes: number, workingHoursOnly: boolean) => number;
  /**
   * Called inside each step, before `due`, with the step's name: so it runs only when the step
   * itself runs, never on the replay of a step already checkpointed. Tests use it to stop a worker
   * inside a step; production leaves it unset.
   */
  onStep?: (name: string) => Promise<void>;
}

/** The workflow id of a schedule: one per case and agent message. */
export const leadNudgesWorkflowId = (businessId: string, caseFileId: string, fromTurnId: string): string =>
  `${LEAD_NUDGES}:${businessId}:${caseFileId}:${fromTurnId}`;

export interface LeadNudges {
  /**
   * Start the schedule for an agent message. A second start for the same message is the schedule
   * already started: its handle comes back and nothing runs twice.
   */
  start(input: LeadNudgesInput): Promise<WorkflowHandle<LeadNudgesResult>>;
  /**
   * Stop the schedule of an agent message. A stop sent while a nudge is running is read at the
   * next wait. Stopping a schedule that does not exist or has finished does nothing.
   */
  cancel(businessId: string, caseFileId: string, fromTurnId: string, reason: LeadNudgeStop): Promise<void>;
  /** The workflow's handle, for its status or result. */
  handle(businessId: string, caseFileId: string, fromTurnId: string): WorkflowHandle<LeadNudgesResult>;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * Milliseconds from `from` until `minutes` of working time have passed on `clock` (sociable hours
 * by default: every day 08:00 to 20:00 Europe/London, since the desk answers every day and a
 * question asked on a Friday afternoon should not wait for Monday), landing inside the clock. Time
 * outside the clock does not count, a start outside it counts from the next opening, and a nudge
 * that would fall due exactly at closing goes at the next opening, since it may be sent only inside
 * the clock.
 *
 * Europe/London is a whole number of hours off UTC and changes only at night, outside every
 * working clock, so the walk goes by UTC hours outside the clock and by wall-clock minutes inside.
 */
export function workingHoursDelayMs(
  from: Date,
  minutes: number,
  clock: WorkingClock = SOCIABLE_HOURS,
): number {
  const start = from.getTime();
  let at = start;
  let left = Math.max(0, minutes) * MINUTE_MS;
  for (;;) {
    const now = new Date(at);
    if (isWithinClock(now, clock)) {
      if (left === 0) return at - start;
      const { hour, minute } = ukParts(now);
      const toClose = ((clock.endHour - hour) * 60 - minute) * MINUTE_MS - (at % MINUTE_MS);
      const take = Math.min(left, toClose);
      at += take;
      left -= take;
    } else {
      at += HOUR_MS - (at % HOUR_MS);
    }
  }
}

/**
 * Register the workflow with the runtime. Register once per process, before `launchDbos`; the
 * registration survives a shutdown and relaunch, which is what recovery needs.
 */
export function registerLeadNudges(deps: LeadNudgesDeps): LeadNudges {
  const minuteMs = deps.minuteMs ?? MINUTE_MS;
  const delay =
    deps.workingDelay ??
    ((from: Date, minutes: number, workingHoursOnly: boolean) =>
      workingHoursOnly ? (workingHoursDelayMs(from, minutes) * minuteMs) / MINUTE_MS : minutes * minuteMs);

  const nudgeStep = async (input: LeadNudgesInput, nudge: number): Promise<LeadNudgeResult> => {
    await deps.onStep?.(`nudge:${nudge}`);
    const workingHoursOnly = input.nudges[nudge - 1]!.workingHoursOnly;
    const at = (deps.now ?? (() => new Date()))();
    if (workingHoursOnly && !isWithinClock(at, SOCIABLE_HOURS))
      return { deferUntil: Date.now() + (workingHoursDelayMs(at, 0) * minuteMs) / MINUTE_MS };
    return deps.due({
      businessId: input.businessId,
      caseFileId: input.caseFileId,
      fromTurnId: input.fromTurnId,
      nudge,
      workingHoursOnly,
    });
  };

  const workflow = DBOS.registerWorkflow(
    async (input: LeadNudgesInput): Promise<LeadNudgesResult> => {
      // Each deadline is counted from the one before, from the inputs alone, so a replay after a
      // restart reaches the same instants whatever the time is when it runs.
      let dueAt = Date.parse(input.sentAt);
      for (const [i, nudge] of input.nudges.entries()) {
        if (i < (input.afterNudge ?? 0)) continue;
        dueAt += delay(new Date(dueAt), nudge.afterMinutes, nudge.workingHoursOnly);
        // Always bounded (decision 4): the deadline is recorded the first time, and a recovered
        // wait keeps it.
        let deadline = dueAt;
        for (let deferred = 0; ; deferred++) {
          const stop = await DBOS.recv<LeadNudgeStop>(STOP_TOPIC, { deadlineEpochMS: Math.ceil(deadline) });
          if (stop !== null) return { outcome: 'cancelled', reason: stop, after: i };
          const sent = await DBOS.runStep(() => nudgeStep(input, i + 1), {
            name: deferred ? `nudge:${i + 1}:defer:${deferred}` : `nudge:${i + 1}`,
          });
          if (sent === 'skipped') return { outcome: 'skipped', at: i + 1 };
          if (typeof sent === 'object') {
            deadline = sent.deferUntil;
            continue;
          }
          break;
        }
      }
      return { outcome: 'finished', sent: input.nudges.length - (input.afterNudge ?? 0) };
    },
    { name: LEAD_NUDGES },
  );

  const handle = (businessId: string, caseFileId: string, fromTurnId: string) =>
    DBOS.retrieveWorkflow<LeadNudgesResult>(leadNudgesWorkflowId(businessId, caseFileId, fromTurnId));

  return {
    start: async (input) => {
      try {
        return await DBOS.startWorkflow(workflow, {
          workflowID: leadNudgesWorkflowId(input.businessId, input.caseFileId, input.fromTurnId),
          workflowIDReusePolicy: 'reject',
        })(input);
      } catch (error) {
        if (!DBOSErrors.isWorkflowIDInUseError(error)) throw error;
        return handle(input.businessId, input.caseFileId, input.fromTurnId);
      }
    },
    cancel: async (businessId, caseFileId, fromTurnId, reason) => {
      try {
        await DBOS.send(leadNudgesWorkflowId(businessId, caseFileId, fromTurnId), reason, STOP_TOPIC);
      } catch (error) {
        // No schedule for that message: nothing to stop. A finished one takes the message unread.
        if (error instanceof DBOSErrors.DBOSNonExistentWorkflowError) return;
        throw error;
      }
    },
    handle,
  };
}
