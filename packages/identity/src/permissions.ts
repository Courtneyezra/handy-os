import { roleGrants, type Capability, type Role } from '@handy-os/contracts';

/** Someone acting in one business, with the roles they hold there right now. */
export interface Principal {
  readonly businessId: string;
  readonly partyId: string;
  readonly roles: readonly Role[];
  /**
   * Scoped grants the principal holds. Never consulted for a capability. A principal carrying grants
   * is a snapshot: a command decides from `requireGrant`, which reads them again, never from one it
   * was handed.
   */
  readonly grants?: readonly ScopedGrant[];
}

/**
 * One scoped grant as `can` reads it, with the revocation, validity and version stored when it was
 * loaded. `can` cannot know a later revocation: `requireGrant` loads the grants again and is the read
 * and execution boundary.
 */
export interface ScopedGrant {
  readonly id: string;
  readonly holderPartyId: string;
  readonly subjects: readonly string[];
  readonly operations: readonly string[];
  readonly version: number;
  readonly validFrom: Date;
  /** Null: holds until revoked. */
  readonly validUntil: Date | null;
  readonly revoked: boolean;
  /** The words saying what the grant is for; `can` does not read them. */
  readonly scope: string | null;
}

/** A question about one operation on one subject, at one instant. */
export interface ScopedRequest {
  readonly operation: string;
  readonly subject: string;
  readonly at: Date;
  /** When given, only a grant at exactly this version answers: a right whose version moved allows nothing. */
  readonly version?: number;
}

export class PermissionDeniedError extends Error {
  constructor(
    readonly partyId: string,
    readonly capability: Capability | string,
  ) {
    super(`party ${partyId} may not ${capability} in this business`);
    this.name = 'PermissionDeniedError';
  }
}

/**
 * THE ONE PERMISSION CHECK. Whether a principal may do something is whether one of their roles is
 * granted that capability in the role table (@handy-os/contracts); a scoped request is answered by
 * the grants the principal carries and never by a role. A command that acts on a scoped request calls
 * `requireGrant`, which loads the grants again, so a revoked or expired grant stops allowing it.
 * Nothing decides access by comparing a role's name.
 */
export function can(principal: Principal, what: Capability | ScopedRequest): boolean {
  if (typeof what === 'string') return principal.roles.some((role) => roleGrants(role, what));
  // A scoped operation is allowed by a grant that names it, never by a role: an owner with no grant
  // for this subject is refused.
  return (principal.grants ?? []).some(
    (g) =>
      !g.revoked &&
      g.holderPartyId === principal.partyId &&
      g.operations.includes(what.operation) &&
      g.subjects.includes(what.subject) &&
      g.validFrom.getTime() <= what.at.getTime() &&
      (g.validUntil === null || what.at.getTime() < g.validUntil.getTime()) &&
      (what.version === undefined || g.version === what.version),
  );
}

export function requireCapability(principal: Principal, capability: Capability): void {
  if (!can(principal, capability)) throw new PermissionDeniedError(principal.partyId, capability);
}
