import { roleGrants, type Capability, type Role } from '@handy-os/contracts';

/** Someone acting in one business, with the roles they hold there right now. */
export interface Principal {
  readonly businessId: string;
  readonly partyId: string;
  readonly roles: readonly Role[];
  /**
   * Scoped grants the principal holds, as they were when loaded. Never consulted for a capability. A
   * command decides from `requireGrant`, which reads them again, never from a principal it was handed.
   */
  readonly grants?: readonly ScopedGrant[];
}

/** One scoped grant as `can` reads it: who holds it, what it covers, its window and version. */
export interface ScopedGrant {
  readonly id: string;
  readonly holderPartyId: string;
  readonly subjects: readonly string[];
  readonly operations: readonly string[];
  readonly version: number;
  readonly validFrom: Date;
  /** Null: holds until revoked. */
  readonly validUntil: Date | null;
  readonly revokedAt: Date | null;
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
 * granted that capability in the role table (@handy-os/contracts). A scoped request is answered by the
 * grants the principal carries and never by a role, so an owner with no grant for a subject is refused.
 * Nothing decides access by comparing a role's name.
 */
export function can(principal: Principal, what: Capability | ScopedRequest): boolean {
  if (typeof what === 'string') return principal.roles.some((role) => roleGrants(role, what));
  return (principal.grants ?? []).some(
    (g) =>
      g.revokedAt === null &&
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
