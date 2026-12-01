/**
 * A possible scope change re-prices itself (the founder, 24 Nov 2026).
 *
 * A customer who has her quote says something that may change the work ("I'll buy a new panel
 * instead"). The desk used to hold that for Ben and hide the quote until he acted, with nobody
 * owning it. Now, where the price that stands is Handy's own (approved by the system under customer
 * picks, before she has accepted it) and the change is not a restricted matter, the desk runs the
 * quote drafter again for the work as it now stands, through the one price writer, before it
 * replies (`Desk.repriceScopeChange` in @handy-os/agents). Since 26 Nov 2026 the desk first answers
 * her and asks once whether to update her quote, and re-prices only on her yes (`./requote.ts` in
 * @handy-os/agents); a change that moves nothing is told as standing and never frozen. This file is
 * the host's side of it:
 *
 * - `repricesItself`: would the desk re-price a change on this job itself? Only then is she asked.
 * - `begin`: is there a price of Handy's own to re-price, on one job? It records the router's
 *   reading of the change (`recordScopeAmendment`), and answers with the standing version, with what
 *   an earlier attempt of the same turn already settled, or with null (a person reviews it).
 * - `settle`: what the price writer did. Charging the same (`sameCharge` in @handy-os/quoting), the
 *   standing version was kept: nothing was written, her price lock stands, nothing is frozen and
 *   nothing reaches Ben. Charging differently, the new version superseded the old: the offers that
 *   stood on the old work are lapsed, their held days released (`lapseOffersOfRepricedJob`), and the
 *   job's Feed post is revised to the new lines (`reviseJobPost`). The new version's own price lock
 *   starts when she next opens it, as a reissue's does: a lock holds one version's price, and the
 *   work is no longer what that price was for. The outcome is recorded once a turn on the decision
 *   log (`quote.reprice_*`), so a retried turn re-prices nothing twice.
 *
 * A quote the handyman who holds the job approved is revised instead (the captain, 30 Nov 2026):
 * `revises` says a change on it is drafted at once, `begin` answers with the version to revise from
 * (the revision already waiting for him, else his approved version), and the price writer writes the
 * new version beside his approved one (`revisableVersion`, `draftAgentQuote` in @handy-os/quoting).
 * His approved version stays hers to book; the revision goes to him to approve, and its link goes
 * once he has (`settle` answers `revising`). Nothing on the Feed changes until then.
 *
 * A re-price that fails, or a change this file answers null for, is held as before, and Ben's card
 * for it is `quote_frozen` (@handy-os/desk `raiseConversationHolds`).
 */
import { systemActor } from '@handy-os/contracts';
import type { CaseFile, Turn } from '@handy-os/desk';
import { loadCaseFile, recordAgentDecision, recordScopeAmendment } from '@handy-os/desk';
import { holdForWhichJob } from '@handy-os/comms';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { lapseOffersOfRepricedJob, reviseJobPost } from '@handy-os/orchestration';
import { loadQuoteVersion, repriceableVersion, revisableVersion } from '@handy-os/quoting';
import type { RepriceOutcome } from '@handy-os/agents';
import { and, eq } from 'drizzle-orm';

const REPRICE = systemActor('desk-scope-review');

const receiptKey = (turnId: string) => `quote-reprice:${turnId}`;

/** What an earlier attempt of this turn settled, read from the decision log. */
async function settledOnTurn(scope: BusinessScope, turnId: string): Promise<RepriceOutcome | null> {
  const [prior] = await scope.tx
    .select({ payload: schema.events.payload })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.idempotencyKey, `agent.decided:${receiptKey(turnId)}`),
      ),
    );
  const action = (prior?.payload as { action?: string } | undefined)?.action;
  return action === 'quote.reprice_unchanged'
    ? 'unchanged'
    : action === 'quote.reprice_updated'
      ? 'updated'
      : action === 'quote.reprice_repricing'
        ? 'repricing'
        : action === 'quote.reprice_revising'
          ? 'revising'
          : null;
}

/** Whether the version was redrafted from its source after this turn arrived: an earlier attempt of the turn wrote it. */
async function redraftedSince(
  scope: BusinessScope,
  input: { jobId: string; turnId: string; sourceVersionId: string },
): Promise<boolean> {
  const { events } = schema;
  const [arrived] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, input.turnId),
        eq(events.type, 'turn.recorded'),
      ),
    );
  const [drafted] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.idempotencyKey, `quote.agent_draft:${input.jobId}:redraft:${input.sourceVersionId}`),
      ),
    );
  return !!arrived && !!drafted && drafted.seq > arrived.seq;
}

/** Whether this version was written after this turn arrived: an earlier attempt of the turn wrote it. */
async function writtenSince(scope: BusinessScope, input: { turnId: string; versionId: string }) {
  const { events } = schema;
  const [arrived] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, input.turnId),
        eq(events.type, 'turn.recorded'),
      ),
    );
  const [written] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, input.versionId),
        eq(events.type, 'quote.version_drafted'),
      ),
    );
  return !!arrived && !!written && written.seq > arrived.seq;
}

async function settle(
  scope: BusinessScope,
  input: {
    caseFileId: string;
    jobId: string;
    turnId: string;
    sourceVersionId: string;
    versionId: string;
    unchanged: boolean;
  },
  now: Date,
): Promise<RepriceOutcome> {
  const settled = await settledOnTurn(scope, input.turnId);
  if (settled) return settled;
  let outcome: RepriceOutcome = 'unchanged';
  if (!input.unchanged) {
    const version = await loadQuoteVersion(scope, input.versionId);
    // A revision is not the quote until its handyman approves it: the job stays as it is meanwhile.
    if (version?.status === 'revision') outcome = 'revising';
    else {
      // The offers that stood were priced for the old work; the Feed shows the work as it now is.
      await lapseOffersOfRepricedJob(scope, input.jobId, now);
      await reviseJobPost(scope, { jobId: input.jobId, versionId: input.versionId, by: REPRICE, now });
      outcome = version?.status === 'approved' ? 'updated' : 'repricing';
    }
  }
  await recordAgentDecision(scope, {
    caseFileId: input.caseFileId,
    turnId: input.turnId,
    jobId: input.jobId,
    agent: 'quote',
    action: `quote.reprice_${outcome}`,
    autonomy: 'auto',
    arguments: { versionId: input.versionId, sourceVersionId: input.sourceVersionId },
    rationale:
      outcome === 'unchanged'
        ? 'the change re-priced to the same charge: the standing quote stays open'
        : outcome === 'revising'
          ? 'the change re-priced to a different charge: a revision waits for the handyman, and the approved quote stays open'
          : 'the change re-priced to a different charge: a new version replaced the standing quote',
    at: now,
    idempotencyKey: receiptKey(input.turnId),
  });
  return outcome;
}

/** Whether the desk would re-price a change on this job itself: Handy's own price stands on it. */
export async function repricesItself(scope: BusinessScope, jobId: string): Promise<boolean> {
  return (await repriceableVersion(scope, jobId)) !== null;
}

/** Whether a change on this job would be drafted as a revision for the handyman who approved its quote. */
export async function revisesForHandyman(scope: BusinessScope, jobId: string): Promise<boolean> {
  return (await revisableVersion(scope, jobId)) !== null;
}

/** The host's side of the desk's re-price (`DeskDeps.reprice` in @handy-os/agents). */
export function scopeReprice(
  db: Database,
  context: BusinessContext,
  deps: {
    now?: () => Date;
    assertCurrent?: (scope: BusinessScope) => Promise<void>;
    amendable: (scope: BusinessScope, jobId: string) => Promise<boolean>;
  },
) {
  const now = deps.now ?? (() => new Date());
  return {
    // Only a change the desk would re-price itself is put to her to confirm first; the rest is held
    // for a person as before (the founder, 26 Nov 2026).
    repricesItself: (file: CaseFile) =>
      withBusiness(db, context, async (scope) => {
        const stored = await loadCaseFile(scope, file.id);
        if (!stored?.jobId || !(await deps.amendable(scope, stored.jobId))) return false;
        return repricesItself(scope, stored.jobId);
      }),
    revises: (file: CaseFile) =>
      withBusiness(db, context, async (scope) => {
        const stored = await loadCaseFile(scope, file.id);
        if (!stored?.jobId || !(await deps.amendable(scope, stored.jobId))) return false;
        return revisesForHandyman(scope, stored.jobId);
      }),
    begin: (file: CaseFile, turn: Turn) =>
      withBusiness(db, context, async (scope) => {
        await deps.assertCurrent?.(scope);
        const stored = await loadCaseFile(scope, file.id);
        if (!stored?.jobId) return null;
        const jobId = stored.jobId;
        const settled = await settledOnTurn(scope, turn.id);
        if (settled) return { settled };
        if (!(await deps.amendable(scope, jobId))) return null;
        const standing = await repriceableVersion(scope, jobId);
        const revisable = standing ? null : await revisableVersion(scope, jobId);
        if (!standing && !revisable) return null;
        const turnIds = turn.burst ?? [turn.id];
        await recordScopeAmendment(scope, turnIds);
        // A message that could be about more than one job is placed on one by a person first.
        if (await holdForWhichJob(scope, { turnIds, by: REPRICE })) return null;
        if (revisable) {
          // An earlier attempt of this turn wrote the revision and failed before it settled.
          if (
            revisable.revisionId &&
            (await writtenSince(scope, { turnId: turn.id, versionId: revisable.revisionId }))
          )
            return {
              settled: await settle(
                scope,
                {
                  caseFileId: file.id,
                  jobId,
                  turnId: turn.id,
                  sourceVersionId: revisable.approvedVersionId,
                  versionId: revisable.revisionId,
                  unchanged: false,
                },
                now(),
              ),
            };
          return { sourceVersionId: revisable.revisionId ?? revisable.approvedVersionId };
        }
        if (!standing) return null;
        // An earlier attempt of this turn wrote the new version and failed before it settled.
        if (
          standing.supersedesVersionId &&
          (await redraftedSince(scope, {
            jobId,
            turnId: turn.id,
            sourceVersionId: standing.supersedesVersionId,
          }))
        )
          return {
            settled: await settle(
              scope,
              {
                caseFileId: file.id,
                jobId,
                turnId: turn.id,
                sourceVersionId: standing.supersedesVersionId,
                versionId: standing.versionId,
                unchanged: false,
              },
              now(),
            ),
          };
        return { sourceVersionId: standing.versionId };
      }),
    settle: (
      file: CaseFile,
      turn: Turn,
      drafted: { sourceVersionId: string; versionId: string; unchanged: boolean },
    ) =>
      withBusiness(db, context, async (scope) => {
        await deps.assertCurrent?.(scope);
        const stored = await loadCaseFile(scope, file.id);
        if (!stored?.jobId) throw new Error('the re-priced conversation has no job');
        return settle(
          scope,
          { caseFileId: file.id, jobId: stored.jobId, turnId: turn.id, ...drafted },
          now(),
        );
      }),
  };
}
