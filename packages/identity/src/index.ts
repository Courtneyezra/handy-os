/**
 * @handy-os/identity
 *
 * Who someone is in a business and what they may do: role assignments, the one permission check,
 * who may sign in (login identities, by invitation), and the seam the hosted login (Clerk) sits
 * behind. Parties, identifiers and consent commands are a later change.
 */
export {
  authenticate,
  createStubAuthProvider,
  type AuthIdentity,
  type AuthProvider,
  type AuthRequest,
} from './auth';
export {
  applyClerkWebhook,
  CLERK_METADATA_KEY,
  ClerkConfigError,
  ClerkWebhookNotConfiguredError,
  ClerkWebhookVerificationError,
  clerkInvitationMetadata,
  createClerkAuthProvider,
  loadClerkConfig,
  verifyClerkWebhook,
  type ClerkAuthOptions,
  type ClerkConfig,
  type ClerkVerificationKey,
  type ClerkWebhookDelivery,
  type ClerkWebhookEvent,
  type ClerkWebhookOutcome,
} from './clerk';
export {
  claimLogin,
  INVITE_LIFETIME_DAYS,
  inviteLogin,
  linkLogin,
  resolveLogin,
  revokeLogin,
  type ClaimOutcome,
  type LoginClaim,
  type LoginInvitation,
  type LoginLink,
} from './logins';
export { can, PermissionDeniedError, requireCapability, type Principal } from './permissions';
export { assignRole, loadPrincipal, revokeRole, type RoleChange } from './roles';
