/**
 * The harness's own setup check, run before a journey touches the application. The harness answers its
 * date-sensitive setup from a scripted response; a refusal is named as a setup failure and the
 * application is never called (Revision 15 case Q04, whose frozen input carries the same day on the
 * case clock and the fixtures and still has the harness answer `FIXTURE_CLOCK_DATE_REJECTED`).
 * The check reads that response and never works a refusal out from the dates.
 */
export const FIXTURE_CLOCK_DATE_REJECTED = 'FIXTURE_CLOCK_DATE_REJECTED';

export interface HarnessPreflight {
  /** The instant the case's clock starts at, with its offset: `2027-04-16T09:00:00+01:00`. */
  caseClock: string;
  /** The calendar day the fixtures were written for: `2027-04-16`. */
  fixtureNowDate: string;
  /** What the harness answers in its date-sensitive setup, before the application; no code is an acceptance. */
  harnessResponse: { phase: 'date_sensitive_setup'; errorCode?: string };
  /** The journey exists to show the harness refuses this setup; absent, it must be accepted. */
  rejects?: true;
  /** What the case's frozen input expects of the check: how it is classified, and that the application was not invoked. */
  expects?: {
    classification: 'blocked' | 'ready';
    failureSource: 'harness_setup' | null;
    applicationInvoked: false;
  };
}

export interface PreflightResult {
  result: typeof FIXTURE_CLOCK_DATE_REJECTED | 'accepted';
  classification: 'blocked' | 'ready';
  failureSource: 'harness_setup' | null;
  applicationInvoked: false;
}

export function preflightHarnessDate(check: HarnessPreflight): PreflightResult {
  if (check.harnessResponse.errorCode === FIXTURE_CLOCK_DATE_REJECTED)
    return {
      result: FIXTURE_CLOCK_DATE_REJECTED,
      classification: 'blocked',
      failureSource: 'harness_setup',
      applicationInvoked: false,
    };
  return { result: 'accepted', classification: 'ready', failureSource: null, applicationInvoked: false };
}
