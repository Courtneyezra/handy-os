/**
 * The names of the runs of the calls the system places for the office. A run is `ben:` and what asked
 * for the call; a booked callback's one retry ends `:retry`; a call-now is the desk's (`ben:desk:`).
 */

/** The end of the run of Ben's one retry of a booked callback. */
export const BEN_RETRY = ':retry';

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
