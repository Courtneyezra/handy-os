/**
 * @handy-os/identity
 *
 * Who someone is in a business and what they may do: role assignments, the one permission check, and
 * the seam an auth library sits behind. Parties, identifiers and consent commands are a later change.
 */
export { authenticate, createStubAuthProvider, type AuthProvider, type AuthSession } from './auth';
export { can, PermissionDeniedError, requireCapability, type Principal } from './permissions';
export { assignRole, loadPrincipal, revokeRole, type RoleChange } from './roles';
