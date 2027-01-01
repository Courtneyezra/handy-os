/**
 * The vocabulary of scoped grants: one holder may do named operations on named records for a window.
 * A grant is never a role. `can` (@handy-os/identity) answers a scoped request from the grants alone.
 */

/** An operation a scoped grant allows: a lower-case word, never a wildcard. */
export const SCOPED_OPERATION_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * The switch that lets a grant be issued (@handy-os/identity `grantScoped`). Off until every running
 * build reads `access_grants` and the `grant.*` events, so a deploy or a rollback never meets a grant
 * its build cannot read.
 */
export const SCOPED_GRANTS_SETTING = 'identity.scoped_grants';
