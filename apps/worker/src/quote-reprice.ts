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
 * @handy-os/agents), except where she asked its price or outright for added work (HAO-846, 17 Dec 2026): that is priced onto the open
 * quote at once and Ben is told. A pending ask waits for her yes or no. A change that moves nothing
 * is told as standing and never frozen. A price that
 * has not reached her yet is re-priced on the turn without asking. This file is the host's side of it:
 *
 * - `repricesItself`: would the desk re-price a change on this job itself? Only then is she asked.
 * - `unsent`: has the approved price yet to reach her? Then she is not asked.
 * - `begin`: is there a price of Handy's own to re-price, on one job? It records the router's
 *   reading of the change (`recordScopeAmendment`), and answers with the standing version and the
 *   jobs on it, with what an earlier attempt of the same turn already settled, or with null (a
 *   person reviews it).
 * - `settle`: what the price writer did. Charging the same (`sameCharge` in @handy-os/quoting), the
 *   standing version was kept: nothing was written, her price lock stands, nothing is frozen and
 *   nothing reaches Ben. Charging differently, the new version superseded the old: the
 *   job's Feed post is revised to the new lines (`reviseJobPost`). The new version's own price lock
 *   starts when she next opens it, as a reissue's does: a lock holds one version's price, and the
 *   work is no longer what that price was for. The outcome is recorded once a turn on the decision
 *   log (`quote.reprice_*`), so a retried turn re-prices nothing twice.
 *
 * A price Ben typed stays on each job the drafter says the change left alone, with that job's time,
 * parts and words; Handy prices the rest (`bensLine` in @handy-os/quoting).
 *
 * A price the job's handyman approved while handymen still priced is re-priced the same way
 * (`repriceableVersion`). Where a revision of it was left waiting, the redraft is read from that
 * revision, the later reading of the work, and replaces both.
 *
 * A re-price that fails, or a change this file answers null for, is held as before, and Ben's card
 * for it is `quote_frozen` (@handy-os/desk `raiseConversationHolds`).
 */
import { systemActor } from '@handy-os/contracts';
import type { CaseFile, Turn } from '@handy-os/desk';
import { loadCaseFile, recordAgentDecision, recordScopeAmendment } from '@handy-os/desk';
import { holdForWhichJob } from '@handy-os/comms';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { reviseJobPost } from '@handy-os/orchestration';
import {
  loadQuoteVersion,
  priorAttempt,
  repriceableVersion,
  unsentApprovedVersion,
  waitingRevision,
} from '@handy-os/quoting';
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
    // The Feed shows the work as it now is.
    await reviseJobPost(scope, { jobId: input.jobId, versionId: input.versionId, by: REPRICE, now });
    outcome = version?.status === 'approved' ? 'updated' : 'repricing';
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
        : 'the change re-priced to a different charge: a new version replaced the standing quote',
    at: now,
    idempotencyKey: receiptKey(input.turnId),
  });
  return outcome;
}

/** Whether the desk would re-price a change on this job itself (`repriceableVersion`). */
export async function repricesItself(scope: BusinessScope, jobId: string): Promise<boolean> {
  return (await repriceableVersion(scope, jobId)) !== null;
}

/** Whether the standing price is Handy's own, not one a handyman approved while handymen still priced. */
export async function standingPriceIsHandys(scope: BusinessScope, jobId: string): Promise<boolean> {
  return (await repriceableVersion(scope, jobId))?.handyPriced === true;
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
    handyPriced: (file: CaseFile) =>
      withBusiness(db, context, async (scope) => {
        const stored = await loadCaseFile(scope, file.id);
        return !!stored?.jobId && (await standingPriceIsHandys(scope, stored.jobId));
      }),
    unsent: (file: CaseFile) =>
      withBusiness(db, context, async (scope) => {
        const stored = await loadCaseFile(scope, file.id);
        return !!stored?.jobId && !!(await unsentApprovedVersion(scope, stored.jobId));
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
        if (!standing) return null;
        const waiting = await waitingRevision(scope, jobId);
        const turnIds = turn.burst ?? [turn.id];
        await recordScopeAmendment(scope, turnIds);
        // A message that could be about more than one job is placed on one by a person first.
        if (await holdForWhichJob(scope, { turnIds, by: REPRICE })) return null;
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
        const sourceVersionId = waiting ?? standing.versionId;
        const source = await priorAttempt(scope, jobId, sourceVersionId);
        return {
          sourceVersionId,
          // An either-or option is not a job of its own: the line it may replace stands for the pair.
          standing: (source?.lines ?? []).filter((line) => !line.insteadOf).map((line) => line.description),
        };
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
