import { randomUUID } from 'node:crypto';
import {
  isUuid,
  partyActor,
  SCOPED_GRANTS_SETTING,
  SCOPED_OPERATION_PATTERN,
  systemActor,
  type Actor,
  type EventType,
} from '@handy-os/contracts';
import { appendEvent, schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { can, PermissionDeniedError, type ScopedGrant } from './permissions';
import { loadPrincipal } from './roles';

const { accessGrants, events, settings } = schema;

export interface ScopedGrantInput {
  /** The party giving the grant: a party of this business who can manage roles when it is written. */
  grantorPartyId: string;
  holderPartyId: string;
  /** The ids of the records it covers. At least one; a grant never covers a kind of record. */
  subjects: readonly string[];
  /** The operations it allows, each a word of its own; there is no wildcard. */
  operations: readonly string[];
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
  if (Number.isNaN(input.validFrom.getTime())) refuse('a grant starts at a real time');
  if (input.validUntil && !(input.validUntil.getTime() > input.validFrom.getTime()))
    refuse('a grant ends after it starts');
}

const toGrant = (row: typeof accessGrants.$inferSelect): ScopedGrant => ({
  id: row.id,
  holderPartyId: row.holderPartyId,
  subjects: row.subjects,
  operations: row.operations,
  validFrom: row.validFrom,
  validUntil: row.validUntil,
  revokedAt: row.revokedAt,
});

const sorted = (values: readonly string[]) => JSON.stringify([...values].sort());
const sameContent = (row: typeof accessGrants.$inferSelect, input: ScopedGrantInput): boolean =>
  row.holderPartyId === input.holderPartyId &&
  sorted(row.subjects) === sorted(input.subjects) &&
  sorted(row.operations) === sorted(input.operations) &&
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
      version: 1,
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
 * revoked. Revoking a grant already revoked changes nothing. Its update waits for a command holding the
 * grant (`requireGrant`), so its event is recorded after that command's act.
 */
export async function revokeScoped(
  scope: BusinessScope,
  input: { grantorPartyId: string; grantId: string; at: Date },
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
      ),
    )
    .returning({ version: accessGrants.version, holderPartyId: accessGrants.holderPartyId });
  if (!row) {
    const [held] = await scope.tx
      .select({ version: accessGrants.version })
      .from(accessGrants)
      .where(and(eq(accessGrants.businessId, scope.businessId), eq(accessGrants.id, input.grantId)));
    if (!held) return refuse('there is no such grant in this business');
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

/** A stored grant with the places on the event record where it was issued and revoked. */
export interface StoredGrant extends ScopedGrant {
  readonly issuedSeq: number | null;
  readonly revokedSeq: number | null;
}

/**
 * Every scoped grant of the business as stored. The record's order of its `grant.issued` and
 * `grant.revoked` events says when it began and stopped covering acts: a revocation's own time is its
 * caller's word, and a grant issued later covers nothing done before it, whatever window it names.
 */
export async function storedGrants(scope: BusinessScope): Promise<StoredGrant[]> {
  const rows = await scope.tx
    .select()
    .from(accessGrants)
    .where(eq(accessGrants.businessId, scope.businessId));
  const marks = await scope.tx
    .select({ subjectId: events.subjectId, type: events.type, seq: events.seq })
    .from(events)
    .where(
      and(eq(events.businessId, scope.businessId), inArray(events.type, ['grant.issued', 'grant.revoked'])),
    );
  const seqOf = (id: string, type: string) =>
    marks.find((mark) => mark.subjectId === id && mark.type === type)?.seq ?? null;
  return rows.map((row) => ({
    ...toGrant(row),
    issuedSeq: seqOf(row.id, 'grant.issued'),
    revokedSeq: seqOf(row.id, 'grant.revoked'),
  }));
}

/** What a command asks a grant for: one operation on one subject. The instant is the check's own. */
export interface GrantAsk {
  readonly operation: string;
  readonly subject: string;
}

/**
 * The check a command makes before it acts under a grant, in the transaction that writes the act. It
 * reads the holder's live grants for this ask at the clock's instant, never one the caller names, and
 * holds their rows with a shared lock until the transaction ends: a revocation then waits for the act,
 * and one that committed first is read here and refuses it.
 */
export async function requireGrant(
  scope: BusinessScope,
  partyId: string,
  ask: GrantAsk,
): Promise<{ grant: ScopedGrant; at: Date }> {
  const rows = await scope.tx
    .select()
    .from(accessGrants)
    .where(
      and(
        eq(accessGrants.businessId, scope.businessId),
        eq(accessGrants.holderPartyId, partyId),
        isNull(accessGrants.revokedAt),
        sql`${accessGrants.operations} ? ${ask.operation}`,
        sql`${accessGrants.subjects} ? ${ask.subject}`,
      ),
    )
    .for('share');
  const at = new Date();
  const principal = await loadPrincipal(scope, partyId);
  const grant = rows
    .map(toGrant)
    .find((g) => principal && can({ ...principal, grants: [g] }, { ...ask, at }));
  if (!grant) throw new PermissionDeniedError(partyId, ask.operation);
  return { grant, at };
}

/** One kind of recorded act that needs a scoped grant: the event that records it and what it is. */
export interface ScopedActKind {
  type: EventType;
  operation: string;
  /** The subject the act is on, read from its event; null when this event is not such an act. */
  subjectOf: (event: { actor: string; subjectId: string; payload: unknown }) => string | null;
}

/**
 * The two writers that close a commitment on the record that closed it, with no grant: the commitments
 * sweep (`COMMITMENTS_ACTOR` in `@handy-os/orchestration`), on its card's resolution, and the seed.
 * Named here because identity may not import orchestration; any other system actor is not exempt.
 */
const RECORD_CLOSERS: readonly Actor[] = [systemActor('commitments'), systemActor('seed')];

/**
 * The recorded acts that need a scoped grant. A commitment closed by anyone but the sweep or the seed
 * is one: a person, an agent or any other code needs a grant to close that commitment.
 */
export const SCOPED_ACTS: readonly ScopedActKind[] = [
  {
    type: 'commitment.closed',
    operation: 'close_commitment',
    subjectOf: (event) => (RECORD_CLOSERS.includes(event.actor as Actor) ? null : event.subjectId),
  },
];

/** One act read from the event record: who did which operation on which subject, when and where. */
export interface RecordedScopedAct {
  id: string;
  seq: number;
  byPartyId: string;
  operation: string;
  subject: string;
  at: Date;
}

/**
 * Every act on the record that needs a scoped grant. An act by an agent or by code keeps its actor
 * as `byPartyId`, so no grant, which a party holds, can cover it.
 */
export async function recordedScopedActs(scope: BusinessScope): Promise<RecordedScopedAct[]> {
  const rows = await scope.tx
    .select()
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(
          events.type,
          SCOPED_ACTS.map((kind) => kind.type),
        ),
      ),
    )
    .orderBy(events.seq);
  return rows.flatMap((row) =>
    SCOPED_ACTS.flatMap((kind) => {
      const subject = kind.type === row.type ? kind.subjectOf(row) : null;
      if (subject === null) return [];
      const byPartyId = /^party:(.+)$/.exec(row.actor)?.[1] ?? row.actor;
      return [
        { id: row.id, seq: row.seq, byPartyId, operation: kind.operation, subject, at: row.occurredAt },
      ];
    }),
  );
}
