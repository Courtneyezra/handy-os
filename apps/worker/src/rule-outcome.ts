/**
 * Whether a handler's own typed answer says its rule did something. The decision record is of what
 * rules did, so a clock that found nothing due, a notice already sent, a checkout that had not
 * expired or a retired clock leaves no `rule.acted`. A handler that returns nothing, or an answer not
 * listed here, acted: the list is closed and each word is one a handler returns today.
 */
const DID_NOTHING = new Set([
  'retired',
  'skipped',
  'not_due',
  'unchanged',
  'already',
  'refused',
  'completion_held',
]);

export function ruleActed(result: unknown): boolean {
  if (result === false || result === null) return false;
  if (typeof result === 'string') return !DID_NOTHING.has(result);
  if (typeof result === 'object' && result !== null && 'outcome' in result) {
    const { outcome } = result as { outcome: unknown };
    return typeof outcome !== 'string' || !DID_NOTHING.has(outcome);
  }
  return true;
}
