/**
 * The open cards the desk would no longer raise. Ben is brought in for a complaint, a legal threat,
 * a refund or money that does not match, and abuse, a child or a doubt about who someone is; the desk
 * handles the rest and says so in Activity. This closes what was raised before that rule: flags,
 * hand-overs for other reasons, urgent and safety cards, sure stops already honoured, and failed
 * turns a later reply has passed.
 *
 * A card is closed only where the customer has had a reply since: one still waiting keeps it.
 */
import {
  EXCEPTION_CONTEXT,
  STRICT_HANDOFFS_ACTOR,
  type Actor,
  type ExceptionContext,
} from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { and, eq, gt, inArray, isNull } from 'drizzle-orm';
import { coveredByReply, type CaseFile, type HeldItem } from './case-file';
import { loadCaseFile, saveCaseFile } from './database-store';
import { escalationsInHold, resolveException } from './exceptions';
import { heldKindOf } from './hold-reasons';
import { erasureMatch } from './lexicon';
import { overtakenFailures, recordRuleRelease } from './model-retry';

const { exceptions, turns } = schema;

const RULE = {
  id: 'strict-handoffs',
  words: 'Closed by itself: the desk handles this and notes it in Activity',
};

/** What the router may read that no longer puts a customer in front of Ben. */
const DESK_HANDLES: ReadonlySet<string> = new Set(['safety', 'urgent', 'low_confidence']);

/** The lead agent's hand-over reasons that were taken from it. */
const RETIRED_REASONS: ReadonlySet<string> = new Set(['pricing', 'quote_clarification', 'other', 'safety']);

const deskHandles = (escalations: readonly string[]) => escalations.every((e) => DESK_HANDLES.has(e));

/** Whether the rule would not have held this item at all. */
function neverHeldNow(item: HeldItem): boolean {
  if (item.exception || item.proposal || item.optOutReview || item.scopeReview) return false;
  const kind = heldKindOf(item);
  if (kind === 'lead_flag') return true;
  if (kind === 'router_escalation') {
    const named = /^router_(?:escalation|notice):(.*)$/s.exec(item.reason)?.[1];
    return !!named && deskHandles(named.split(',').map((word) => word.trim()));
  }
  if (kind !== 'lead_escalation') return false;
  const word = /^to ben, ([a-z_]+):/.exec(item.reason)?.[1];
  return !!word && RETIRED_REASONS.has(word) && deskHandles(escalationsInHold(item.reason));
}

/** The held items of a file that close now: never held under the rule and answered, or passed by a later reply. */
function closing(file: CaseFile): { neverHeld: HeldItem[]; overtaken: HeldItem[] } {
  const turnOf = (id: string) => file.turns.find((turn) => turn.id === id);
  return {
    neverHeld: file.held.filter((item) => {
      if (!neverHeldNow(item)) return false;
      const turn = item.turnId ? turnOf(item.turnId) : undefined;
      return !turn || coveredByReply(file, turn);
    }),
    overtaken: overtakenFailures(file),
  };
}

/** Whether anything has gone to the conversation since the turn. */
async function answeredSince(scope: BusinessScope, conversationId: string, turnId: string): Promise<boolean> {
  const [turn] = await scope.tx
    .select({ at: turns.occurredAt })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  if (!turn) return false;
  const [later] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, conversationId),
        eq(turns.direction, 'outbound'),
        inArray(turns.status, ['sent', 'delivered']),
        gt(turns.occurredAt, turn.at),
      ),
    )
    .limit(1);
  return !!later;
}

async function turnWordsOf(scope: BusinessScope, turnIds: readonly string[]): Promise<string> {
  const rows = await scope.tx
    .select({ body: turns.body })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, [...turnIds])));
  return rows.map((row) => row.body ?? '').join('\n');
}

type Row = typeof exceptions.$inferSelect;

async function closeCard(scope: BusinessScope, row: Row, by: Actor, at: Date): Promise<boolean> {
  const closed = await resolveException(scope, {
    key: row.publicKey,
    resolution: 'cleared',
    keepHold: true,
    by,
    at,
  });
  return !!closed;
}

/** One open card, closed where the rule would not raise it. Returns whether it was. */
async function sweepCard(scope: BusinessScope, id: string, at: Date): Promise<boolean> {
  const [row] = await scope.tx
    .select()
    .from(exceptions)
    .where(
      and(eq(exceptions.businessId, scope.businessId), eq(exceptions.id, id), isNull(exceptions.resolvedAt)),
    );
  if (!row) return false;
  const by = STRICT_HANDOFFS_ACTOR;
  let escalation: ExceptionContext<'escalation'> | undefined;
  let caseFileId: string | undefined;
  let itemId: string | undefined;
  if (row.kind === 'escalation') {
    escalation = EXCEPTION_CONTEXT.escalation.parse(row.context);
    if (!deskHandles(escalation.escalations)) return false;
    ({ caseFileId, itemId } = escalation);
  } else {
    const recovery = EXCEPTION_CONTEXT.held.parse(row.context).recovery;
    if (!recovery || recovery.approvalInProgress) return false;
    const review = recovery.communicationReview;
    if (review) {
      // A sure stop is honoured the moment it is read; only a request to delete their data is Ben's.
      const sureStop = review.requiresConfirmation === false && review.proposedKind === 'all_contact';
      if (!sureStop || erasureMatch(await turnWordsOf(scope, review.sourceTurnIds))) return false;
      return closeCard(scope, row, by, at);
    }
    ({ caseFileId, itemId } = recovery);
  }
  if (caseFileId && itemId) {
    const stored = await loadCaseFile(scope, caseFileId);
    if (!stored) return false;
    const { neverHeld, overtaken } = closing(stored.file);
    const item = neverHeld.find((held) => held.id === itemId);
    if (!item && !overtaken.some((held) => held.id === itemId)) return false;
    // The save releases what a later reply passed, and clears the card of every item released.
    if (item) recordRuleRelease(stored.file, item, RULE, at);
    await saveCaseFile(scope, stored, { by, now: at });
    return true;
  }
  // An emergency's own card holds no item: it goes once the customer has had the line.
  if (!escalation?.turnId || !row.conversationId) return false;
  if (!(await answeredSince(scope, row.conversationId, escalation.turnId))) return false;
  return closeCard(scope, row, by, at);
}

/** Close every open card the rule would not raise. Safe to run again: a closed card is not read twice. */
export async function closeUnraisedHandoffs(
  db: Database,
  context: BusinessContext,
  at: Date,
): Promise<number> {
  const open = await withBusiness(db, context, (scope) =>
    scope.tx
      .select({ id: exceptions.id })
      .from(exceptions)
      .where(
        and(
          eq(exceptions.businessId, scope.businessId),
          isNull(exceptions.resolvedAt),
          inArray(exceptions.kind, ['escalation', 'held']),
        ),
      ),
  );
  let closed = 0;
  // A card a transaction: one that cannot be read stops the run loudly and keeps what went before it.
  for (const { id } of open)
    if (await withBusiness(db, context, (scope) => sweepCard(scope, id, at))) closed += 1;
  return closed;
}
