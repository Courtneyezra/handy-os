/**
 * The names of the runs of the calls the system places for the office. A run is `ben:` and what asked
 * for the call; a booked callback's one retry ends `:retry`; its one follow-up after the customer did
 * not answer ends `:follow-up`; a call-now is the desk's (`ben:desk:`).
 */

/** The end of the run of Ben's one retry of a booked callback. */
export const BEN_RETRY = ':retry';
/** The end of the run of a booked callback's one follow-up call (rule C17), before any retry. */
export const CALLBACK_FOLLOW_UP = ':follow-up';

/** The run, without its `ben:`, of the follow-up call for a booked callback. */
export function callbackFollowUpRun(exceptionId: string): string {
  return `callback:${exceptionId}${CALLBACK_FOLLOW_UP}`;
}

/** Whether a bridge run is a booked callback's follow-up call, or that call's retry. */
export function isCallbackFollowUpRun(runId: string | null | undefined): boolean {
  return !!runId && runId.replace(/:retry$/, '').endsWith(CALLBACK_FOLLOW_UP);
}

/** Whether a bridge run is the desk's call-now (`ben:desk:...`): rung once, with no retry. */
export function isCallNowRun(runId: string | null | undefined): boolean {
  return !!runId?.startsWith('ben:desk:');
}

/**
 * The run of Ben's one retry of a booked callback's run, without its `ben:`; null when the run is
 * already the retry, or is a call-now, which is never retried (the founder, 19 Nov 2026).
 */
export function benRetryRun(runId: string): string | null {
  return runId.startsWith('ben:') && !runId.endsWith(BEN_RETRY) && !isCallNowRun(runId)
    ? `${runId.slice(4)}${BEN_RETRY}`
    : null;
}
