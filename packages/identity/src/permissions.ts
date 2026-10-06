import { roleGrants, type Capability, type Role } from '@handy-os/contracts';

/** Someone acting in one business, with the roles they hold there right now. */
export interface Principal {
  readonly businessId: string;
  readonly partyId: string;
  readonly roles: readonly Role[];
}

export class PermissionDeniedError extends Error {
  constructor(
    readonly partyId: string,
    readonly capability: Capability,
  ) {
    super(`party ${partyId} may not ${capability} in this business`);
    this.name = 'PermissionDeniedError';
  }
}

/**
 * THE ONE PERMISSION CHECK. Whether a principal may do something is whether one of their roles is
 * granted that capability in the role table (@handy-os/contracts). Nothing decides access by
 * comparing a role's name.
 */
export function can(principal: Principal, capability: Capability): boolean {
  return principal.roles.some((role) => roleGrants(role, capability));
}

export function requireCapability(principal: Principal, capability: Capability): void {
  if (!can(principal, capability)) throw new PermissionDeniedError(principal.partyId, capability);
}
