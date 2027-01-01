/**
 * The vocabulary of scoped grants: one holder may do named operations on named records for a window.
 * A grant is never a role. `can` (@handy-os/identity) answers a scoped request from the grants alone.
 */

/** An operation a scoped grant allows: a lower-case word, never a wildcard. */
export const SCOPED_OPERATION_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * Closing an urgent night report with no visit (desk rulebook E5). Held only by a grant that names the
 * report's repair, so Ben's role alone never closes one.
 */
export const CLOSE_NIGHT_REPORT_NO_VISIT_OPERATION = 'close_night_report_no_visit';
