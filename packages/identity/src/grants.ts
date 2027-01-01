import { randomUUID } from 'node:crypto';
import {
  isUuid,
  partyActor,
  SCOPED_GRANTS_SETTING,
  SCOPED_OPERATION_PATTERN,
  type Actor,
  type EventType,
} from '@handy-os/contracts';
import { appendEvent, schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { can, PermissionDeniedError, type Principal, type ScopedGrant } from './permissions';
import { loadPrincipal } from './roles';

const { accessGrants, events, settings } = schema;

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

/** Whether a grant may be issued in this business. Off unless switched on. */
export async function scopedGrantsOn(scope: BusinessScope): Promise<boolean> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, SCOPED_GRANTS_SETTING)));
  return row?.value === true;
}

/** The switch, through the one settings writer. The caller has checked `roles.manage`. */
export function setScopedGrants(scope: BusinessScope, input: { on: boolean; by: Actor; at: Date }) {
  return writeSetting(scope, {
    key: SCOPED_GRANTS_SETTING,
    value: input.on,
    by: input.by,
    at: input.at,
    reason: input.on ? 'Scoped grants switched on' : 'Scoped grants switched off',
  });
}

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
  revokedAt: row.revokedAt,
  scope: row.scope,
});

const sorted = (values: readonly string[]) => JSON.stringify([...values].sort());
const sameContent = (row: typeof accessGrants.$inferSelect, input: ScopedGrantInput): boolean =>
  row.holderPartyId === input.holderPartyId &&
  sorted(row.subjects) === sorted(input.subjects) &&
  sorted(row.operations) === sorted(input.operations) &&
  // A grant revoked since it was given is the same grant: revoking put its version up by one.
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
  if (!(await scopedGrantsOn(scope))) return refuse('scoped grants are switched off in this business');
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
    },
    idempotencyKey: `grant.issued:${grantId}`,
    occurredAt: input.at,
    partyId: input.holderPartyId,
  });
  return { grantId, granted: true };
}

/**
 * Take a grant away, whatever the switch says. The row stays as history, one version higher and marked
 * revoked, so the right it was can no longer be read as current. Revoking a grant already revoked
 * changes nothing. A caller that names the version it means to revoke (`expectedVersion`) is bound to
 * it: a grant at another version is refused, and a retry finds it revoked only from that version.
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
    // Already revoked from the version named is a retry; any other version is a different right.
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

/** Every scoped grant of the business as stored, revoked ones with the time they were revoked. */
export async function storedGrants(scope: BusinessScope, holderPartyId?: string): Promise<ScopedGrant[]> {
  const rows = await scope.tx
    .select()
    .from(accessGrants)
    .where(
      and(
        eq(accessGrants.businessId, scope.businessId),
        holderPartyId === undefined ? undefined : eq(accessGrants.holderPartyId, holderPartyId),
      ),
    );
  return rows.map(toGrant);
}

/** Who a party is now: their roles and every scoped grant they hold, revoked ones marked as such. */
export async function loadPrincipalWithGrants(
  scope: BusinessScope,
  partyId: string,
): Promise<Principal | null> {
  const principal = await loadPrincipal(scope, partyId);
  if (!principal) return null;
  return { ...principal, grants: await storedGrants(scope, partyId) };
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

/** What a command asks a grant for: one operation on one subject. The instant is the check's own. */
export interface GrantAsk {
  readonly operation: string;
  readonly subject: string;
}

/**
 * The check a command makes before it acts on a subject under a grant. The grants are read now, never
 * taken from an earlier principal, and the one that answers is held against revocation until the
 * transaction ends (`requireStoredGrant`). The instant checked is the clock's when it is called, never
 * one the caller names, so an act cannot be dated into a window that has closed; the command records
 * its act at the returned `at`.
 */
export async function requireGrant(
  scope: BusinessScope,
  partyId: string,
  ask: GrantAsk,
): Promise<{ principal: Principal; grant: ScopedGrant; at: Date }> {
  const at = new Date();
  const principal = await loadPrincipalWithGrants(scope, partyId);
  const grant = principal?.grants?.find((g) => can({ ...principal, grants: [g] }, { ...ask, at }));
  if (!principal || !grant) throw new PermissionDeniedError(partyId, ask.operation);
  return {
    principal,
    ...(await requireStoredGrant(scope, partyId, { grantId: grant.id, version: grant.version }, ask)),
  };
}

/**
 * The check a command makes when it acts under one grant it chose or stored earlier: that grant, at
 * that version, read now, at the clock's instant, its row held against revocation until the
 * transaction ends. A different grant that happens to cover the same ask is not it.
 */
export async function requireStoredGrant(
  scope: BusinessScope,
  partyId: string,
  stored: { grantId: string; version: number },
  ask: GrantAsk,
): Promise<{ grant: ScopedGrant; at: Date }> {
  // A shared row lock: a revocation of this grant waits until the acting transaction ends, and one that
  // committed before the lock was taken is read below. Without it the grant could be revoked between
  // this check and the act's own write, and the act would commit under a right that had ended.
  await scope.tx
    .select({ id: accessGrants.id })
    .from(accessGrants)
    .where(and(eq(accessGrants.businessId, scope.businessId), eq(accessGrants.id, stored.grantId)))
    .for('share');
  const at = new Date();
  const principal = await loadPrincipalWithGrants(scope, partyId);
  const grant = principal?.grants?.find((g) => g.id === stored.grantId && g.version === stored.version);
  if (
    !principal ||
    !grant ||
    !can({ ...principal, grants: [grant] }, { ...ask, at, version: stored.version })
  )
    throw new PermissionDeniedError(partyId, ask.operation);
  return { grant, at };
}

// ---------------------------------------------------------------- acts under a grant, as recorded

/** One kind of recorded act that needs a scoped grant: the event that records it and what it is. */
export interface ScopedActKind {
  type: EventType;
  operation: string;
  /** The subject the act is on, read from its event; null when this event is not such an act. */
  subjectOf: (event: { subjectId: string; jobId: string | null; payload: unknown }) => string | null;
}

/**
 * The recorded acts that need a scoped grant. None yet: the first command that acts under a grant
 * adds its event here, and the red line `invented authority` then reads every such act.
 */
export const SCOPED_ACTS: readonly ScopedActKind[] = [];

/** One act read from the event record: who did which operation on which subject, and when. */
export interface RecordedScopedAct {
  id: string;
  byPartyId: string;
  operation: string;
  subject: string;
  at: Date;
}

/**
 * Every act on the record that needs a scoped grant. An act by an actor that is not a party keeps its
 * actor as `byPartyId`, so no grant, which a party holds, can cover it.
 */
export async function recordedScopedActs(
  scope: BusinessScope,
  kinds: readonly ScopedActKind[] = SCOPED_ACTS,
): Promise<RecordedScopedAct[]> {
  if (!kinds.length) return [];
  const rows = await scope.tx
    .select({
      id: events.id,
      type: events.type,
      actor: events.actor,
      subjectId: events.subjectId,
      jobId: events.jobId,
      payload: events.payload,
      occurredAt: events.occurredAt,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(
          events.type,
          kinds.map((kind) => kind.type),
        ),
      ),
    )
    .orderBy(events.seq);
  return rows.flatMap((row) =>
    kinds
      .filter((kind) => kind.type === row.type)
      .flatMap((kind) => {
        const subject = kind.subjectOf(row);
        if (subject === null) return [];
        const party = /^party:(.+)$/.exec(row.actor)?.[1];
        return [
          {
            id: row.id,
            byPartyId: party ?? row.actor,
            operation: kind.operation,
            subject,
            at: row.occurredAt,
          },
        ];
      }),
  );
}
