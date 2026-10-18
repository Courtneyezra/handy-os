/** The prepared input snapshot, independent of queue ownership and stable business keys. */
import { and, eq, inArray, gt, max } from 'drizzle-orm';
import { schema, type BusinessScope } from '@handy-os/db';
import { type StoredCaseFile } from '@handy-os/desk';
import { conversationControl } from '@handy-os/comms';

export class StaleDeskInputError extends Error {
  readonly code = 'stale_desk_input';
  constructor() {
    super('new customer input or ownership superseded this desk input');
    this.name = 'StaleDeskInputError';
  }
}

/** Structural consumer of the fencing lane's ClaimGuard; it owns claim identity and lease checks. */
export interface DeskClaimGuard {
  assertCurrent(scope: BusinessScope): Promise<void>;
}
export interface DeskInputSnapshot {
  held: StoredCaseFile;
  turnIds: string[];
  holder: string;
}

export function deskInputGuard(claim: DeskClaimGuard, burst: DeskInputSnapshot, allowHumanReview = false) {
  // Capture, never consult the mutable file the models are currently changing.
  const seen = burst.held.file.turns.filter((t) => t.direction === 'inbound').map((t) => t.id);
  const { partyId, conversationId, revision, jobId } = burst.held;
  const contactRevision = burst.held.file.contactRevision;
  let scopeVersion: number | null = null;
  return async (scope: BusinessScope): Promise<void> => {
    await claim.assertCurrent(scope);
    if (jobId) {
      const [job] = await scope.tx
        .select({ scopeVersion: schema.jobs.scopeVersion })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)))
        .for('no key update');
      if (!job || (scopeVersion !== null && job.scopeVersion !== scopeVersion))
        throw new StaleDeskInputError();
      scopeVersion = job.scopeVersion;
    }
    await scope.tx
      .select({ id: schema.parties.id })
      .from(schema.parties)
      .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, partyId)))
      .for('update');
    await scope.tx
      .select({ id: schema.conversations.id })
      .from(schema.conversations)
      .where(
        and(
          eq(schema.conversations.businessId, scope.businessId),
          eq(schema.conversations.id, conversationId),
        ),
      )
      .for('update');
    const [stored] = await scope.tx
      .select({ revision: schema.caseFiles.revision })
      .from(schema.caseFiles)
      .where(
        and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.id, burst.held.file.id)),
      );
    const contact = await conversationControl(scope, conversationId);
    if (
      !stored ||
      stored.revision !== revision ||
      (!allowHumanReview && contact.control === 'human') ||
      (contactRevision && contact.revision !== contactRevision)
    )
      throw new StaleDeskInputError();
    const [boundary] = await scope.tx
      .select({ seq: max(schema.events.seq) })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.type, 'turn.recorded'),
          inArray(schema.events.subjectId, seen),
        ),
      );
    if (!boundary?.seq) throw new StaleDeskInputError();
    const [unseen] = await scope.tx
      .select({ id: schema.turns.id })
      .from(schema.turns)
      .innerJoin(
        schema.events,
        and(
          eq(schema.events.businessId, schema.turns.businessId),
          eq(schema.events.subjectId, schema.turns.id),
          eq(schema.events.type, 'turn.recorded'),
        ),
      )
      .where(
        and(
          eq(schema.turns.businessId, scope.businessId),
          eq(schema.turns.conversationId, conversationId),
          eq(schema.turns.direction, 'inbound'),
          gt(schema.events.seq, boundary.seq),
        ),
      )
      .limit(1);
    if (unseen) throw new StaleDeskInputError();
  };
}
