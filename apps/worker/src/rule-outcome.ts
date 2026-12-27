/**
 * Whether a handler's own typed answer says its rule did something. The decision record is of what
 * rules did, so a clock that found nothing due, a notice already sent, a checkout that had not
 * expired or a retired clock leaves no `rule.acted`. A handler that returns nothing, or an answer not
 * listed here, acted: the list is closed and each word or count is one a handler returns today.
 * A dead handler's recovery is stricter: it must answer that it did something, since several return
 * early on work that no longer needs them, and `recovered ?? false` reads silence there as nothing.
 */
const DID_NOTHING = new Set([
  'retired',
  'skipped',
  'not_due',
  'unchanged',
  'already',
  'refused',
  'completion_held',
  'gave_up',
  'gone',
  'stepped_back',
  'stale',
  'not_sendable',
  'no_app_origin',
  'nothing',
]);

export function ruleActed(result: unknown): boolean {
  if (result === false || result === null) return false;
  if (typeof result === 'string') return !DID_NOTHING.has(result);
  if (typeof result === 'object' && result !== null) {
    const answer = result as { outcome?: unknown; sent?: unknown; alerted?: unknown };
    if (typeof answer.outcome === 'string' && DID_NOTHING.has(answer.outcome)) return false;
    // The counts a reminder and an alert run answer with: none sent, or none chosen, is nothing done.
    if (answer.sent === 0 || answer.alerted === 0) return false;
  }
  return true;
}
