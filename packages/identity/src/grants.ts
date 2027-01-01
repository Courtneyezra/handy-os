import { randomUUID } from 'node:crypto';
import { isUuid, partyActor, SCOPED_OPERATION_PATTERN } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  can,
  PermissionDeniedError,
  type Principal,
  type ScopedGrant,
  type ScopedRequest,
} from './permissions';
import { loadPrincipal } from './roles';

const { accessGrants } = schema;

export interface ScopedGrantInput {
  /**
   * The party giving the grant. Read again in this business when the grant is written: they must
   * hold the capability to manage roles now, and be a party of this business.
   */
  grantorPartyId: string;
  holderPartyId: string;
  /** The ids of the records it covers. At least one; a grant never covers a kind of record. */
  subjects: readonly string[];
  /** The operations it allows, each a word of its own; there is no wildcard. */
  operations: readonly string[];
  /** The version of the right. */
  version?: number;
  validFrom: Date;
  /** Null or absent: holds until revoked. */
  validUntil?: Date | null;
  /** Words saying what it is for. Not interpreted by `can`. */
  scope?: string | null;
  /** The grant's own id and retry key: the same id with the same content records nothing again. */
  id?: string;
  /** When it was given: the time its event carries. */
  at: Date;
}

export class GrantRefusedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'GrantRefusedError';
  }
}

const refuse = (reason: string): never => {
  throw new GrantRefusedError(reason);
};

/** Who may administer grants: a party of this business who holds `roles.manage` as of now. */
async function requireManager(scope: BusinessScope, partyId: string): Promise<void> {
  const principal = await loadPrincipal(scope, partyId);
  if (!principal || !can(principal, 'roles.manage')) throw new PermissionDeniedError(partyId, 'roles.manage');
}

function checkInput(input: ScopedGrantInput): void {
  if (!isUuid(input.holderPartyId)) refuse('a grant is held by a party: holderPartyId must be a uuid');
  if (input.subjects.length === 0) refuse('a grant names at least one subject');
  if (!input.subjects.every(isUuid)) refuse('a grant subject is a record id');
  if (new Set(input.subjects).size !== input.subjects.length) refuse('a grant names each subject once');
  if (input.operations.length === 0) refuse('a grant names at least one operation');
  for (const op of input.operations)
    if (!SCOPED_OPERATION_PATTERN.test(op)) refuse(`${JSON.stringify(op)} is not an operation word`);
  if (new Set(input.operations).size !== input.operations.length) refuse('a grant names each operation once');
  const version = input.version ?? 1;
  if (!Number.isInteger(version) || version < 1) refuse('a grant version is a whole number from 1');
  if (Number.isNaN(input.validFrom.getTime())) refuse('a grant starts at a real time');
  if (input.validUntil && !(input.validUntil.getTime() > input.validFrom.getTime()))
    refuse('a grant ends after it starts');
}

const toGrant = (row: typeof accessGrants.$inferSelect): ScopedGrant => ({
  id: row.id,
  holderPartyId: row.holderPartyId,
  subjects: row.subjects,
  operations: row.operations,
  version: row.version,
  validFrom: row.validFrom,
  validUntil: row.validUntil,
  revoked: row.revokedAt !== null,
  scope: row.scope,
});

const sameContent = (row: typeof accessGrants.$inferSelect, input: ScopedGrantInput): boolean =>
  row.holderPartyId === input.holderPartyId &&
  JSON.stringify([...row.subjects].sort()) === JSON.stringify([...input.subjects].sort()) &&
  JSON.stringify([...row.operations].sort()) === JSON.stringify([...input.operations].sort()) &&
  // A grant revoked since it was given is the same grant: its version is one higher.
  (row.revokedAt === null ? row.version : row.version - 1) === (input.version ?? 1) &&
  row.validFrom.getTime() === input.validFrom.getTime() &&
  (row.validUntil?.getTime() ?? null) === (input.validUntil?.getTime() ?? null) &&
  row.scope === (input.scope ?? null);

/**
 * Give one party named operations on named records, for a window. The grant and its event are written
 * together. Giving the same grant id with the same content changes nothing and says so; the same id
 * with different content is refused. Never a role: nothing here adds a capability to anyone.
 */
export async function grantScoped(
  scope: BusinessScope,
  input: ScopedGrantInput,
): Promise<{ grantId: string; granted: boolean }> {
  await requireManager(scope, input.grantorPartyId);
  checkInput(input);
  if (!(await loadPrincipal(scope, input.holderPartyId)))
    return refuse('the holder is not a party of this business');

  const grantId = input.id ?? randomUUID();
  const version = input.version ?? 1;
  const validUntil = input.validUntil ?? null;
  const actor = partyActor(input.grantorPartyId);
  const [inserted] = await scope.tx
    .insert(accessGrants)
    .values({
      id: grantId,
      businessId: scope.businessId,
      holderPartyId: input.holderPartyId,
      subjects: [...input.subjects],
      operations: [...input.operations],
      version,
      validFrom: input.validFrom,
      validUntil,
      scope: input.scope ?? null,
      grantedBy: actor,
    })
    .onConflictDoNothing()
    .returning({ id: accessGrants.id });
  if (!inserted) {
    const [held] = await scope.tx
      .select()
      .from(accessGrants)
      .where(and(eq(accessGrants.businessId, scope.businessId), eq(accessGrants.id, grantId)));
    if (!held || !sameContent(held, input))
      return refuse('that grant id is already used for a different grant');
    return { grantId, granted: false };
  }
  await appendEvent(scope, {
    type: 'grant.issued',
    actor,
    subjectId: grantId,
    payload: {
      holderPartyId: input.holderPartyId,
      subjects: [...input.subjects],
      operations: [...input.operations],
      version,
      validFrom: input.validFrom.toISOString(),
      validUntil: validUntil?.toISOString() ?? null,
      scoped: Boolean(input.scope),
    },
    idempotencyKey: `grant.issued:${grantId}`,
    occurredAt: input.at,
    partyId: input.holderPartyId,
  });
  return { grantId, granted: true };
}

/**
 * Take a grant away. The row stays as history, one version higher and marked revoked, so the right
 * it was can no longer be read as current. Revoking a grant already revoked changes nothing. A
 * caller that names the version it means to revoke (`expectedVersion`) is bound to it: a grant at
 * another version is refused, and a retry finds it revoked only from that version.
 */
export async function revokeScoped(
  scope: BusinessScope,
  input: { grantorPartyId: string; grantId: string; at: Date; expectedVersion?: number },
): Promise<{ revoked: boolean; version: number | null }> {
  await requireManager(scope, input.grantorPartyId);
  const actor = partyActor(input.grantorPartyId);
  const [row] = await scope.tx
    .update(accessGrants)
    .set({ version: sql`${accessGrants.version} + 1`, revokedAt: input.at, revokedBy: actor })
    .where(
      and(
        eq(accessGrants.businessId, scope.businessId),
        eq(accessGrants.id, input.grantId),
        isNull(accessGrants.revokedAt),
        input.expectedVersion === undefined ? undefined : eq(accessGrants.version, input.expectedVersion),
      ),
    )
    .returning({ version: accessGrants.version, holderPartyId: accessGrants.holderPartyId });
  if (!row) {
    const [held] = await scope.tx
      .select({ version: accessGrants.version, revokedAt: accessGrants.revokedAt })
      .from(accessGrants)
      .where(and(eq(accessGrants.businessId, scope.businessId), eq(accessGrants.id, input.grantId)));
    if (!held) return refuse('there is no such grant in this business');
    // Already revoked from the version named is a retry; any other version is a different grant right.
    if (
      input.expectedVersion !== undefined &&
      (held.revokedAt === null || held.version !== input.expectedVersion + 1)
    )
      return refuse(`grant ${input.grantId} is at version ${held.version}, not ${input.expectedVersion}`);
    return { revoked: false, version: held.version };
  }
  await appendEvent(scope, {
    type: 'grant.revoked',
    actor,
    subjectId: input.grantId,
    payload: { holderPartyId: row.holderPartyId, version: row.version },
    idempotencyKey: `grant.revoked:${input.grantId}`,
    occurredAt: input.at,
    partyId: row.holderPartyId,
  });
  return { revoked: true, version: row.version };
}

/** Who a party is now: their roles and every scoped grant they hold, revoked ones marked as such. */
export async function loadPrincipalWithGrants(
  scope: BusinessScope,
  partyId: string,
): Promise<Principal | null> {
  const principal = await loadPrincipal(scope, partyId);
  if (!principal) return null;
  const rows = await scope.tx
    .select()
    .from(accessGrants)
    .where(and(eq(accessGrants.businessId, scope.businessId), eq(accessGrants.holderPartyId, partyId)));
  return { ...principal, grants: rows.map(toGrant) };
}

/**
 * The grants a holder has, scope words included, read now, for a reader who is the holder or holds
 * `roles.manage` now. Anyone else, or a party of another business, is refused and sees nothing.
 */
export async function readGrants(
  scope: BusinessScope,
  readerPartyId: string,
  holderPartyId: string,
): Promise<ScopedGrant[]> {
  if (readerPartyId === holderPartyId) {
    if (!(await loadPrincipal(scope, readerPartyId)))
      throw new PermissionDeniedError(readerPartyId, 'grants.read');
  } else await requireManager(scope, readerPartyId);
  const holder = await loadPrincipalWithGrants(scope, holderPartyId);
  return [...(holder?.grants ?? [])];
}

/**
 * The check a command makes before it reads or acts on a subject under a grant. The grants are read
 * now, never taken from an earlier principal, so a revoked grant stops allowing the operation at the
 * next call. The answer is `can`'s; the grant returned is the one that answers it.
 */
export async function requireGrant(
  scope: BusinessScope,
  partyId: string,
  request: ScopedRequest,
): Promise<{ principal: Principal; grant: ScopedGrant }> {
  const principal = await loadPrincipalWithGrants(scope, partyId);
  if (!principal) throw new PermissionDeniedError(partyId, request.operation);
  const grant = (principal.grants ?? []).find((g) => can({ ...principal, grants: [g] }, request));
  if (!grant) throw new PermissionDeniedError(partyId, request.operation);
  return { principal, grant };
}

/**
 * The check a command makes when it acts under one grant it stored earlier: that grant, at that
 * version, read now, its row held against revocation until the transaction ends. A different grant
 * that happens to cover the same request is not it.
 */
export async function requireStoredGrant(
  scope: BusinessScope,
  partyId: string,
  stored: { grantId: string; version: number },
  request: ScopedRequest,
): Promise<ScopedGrant> {
  // Shared row lock: a revocation of this grant waits for the transaction that acts under it, and a
  // revocation already committed is read once the lock is held.
  await scope.tx
    .select({ id: accessGrants.id })
    .from(accessGrants)
    .where(and(eq(accessGrants.businessId, scope.businessId), eq(accessGrants.id, stored.grantId)))
    .for('share');
  const principal = await loadPrincipalWithGrants(scope, partyId);
  const grant = (principal?.grants ?? []).find(
    (g) => g.id === stored.grantId && g.version === stored.version,
  );
  if (
    !principal ||
    !grant ||
    !can({ ...principal, grants: [grant] }, { ...request, version: stored.version })
  )
    throw new PermissionDeniedError(partyId, request.operation);
  return grant;
}
