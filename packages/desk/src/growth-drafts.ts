/**
 * The growth drafts' record (HAO-1300): the pages and offers the Handy agent drafts, waiting for the
 * founder's yes. This file saves, lists, answers and lapses them; it drafts nothing and publishes
 * nothing, and an approved draft changes no page or offer yet.
 *
 * Every save and every edit passes the content checks of `checkGrowthDraft` (@handy-os/contracts)
 * against the business's own service area and trades. At most three drafts wait at once, and one
 * nobody answers for fourteen days lapses. Each verdict goes on the decision record with skill
 * growth: the event carries ids and state, the founder's words sit in the erasable
 * `decision_rationales` row the event names.
 */
import { randomUUID } from 'node:crypto';
import {
  checkGrowthDraft,
  DecisionRationale,
  GROWTH_DRAFT_LAPSE_DAYS,
  GROWTH_TRADES,
  GrowthDraftInput,
  GrowthReason,
  MAX_WAITING_GROWTH_DRAFTS,
  systemActor,
  type Actor,
  type GrowthCoverage,
  type GrowthDraftState,
  type GrowthDraftView,
  type GrowthProblem,
  type GrowthRefusal,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { coverageOf } from '@handy-os/domain';
import { and, asc, eq, lte, sql } from 'drizzle-orm';
import { readServiceAreas } from './business-policy';

const { growthDrafts, decisionRationales } = schema;

export class GrowthDraftRefusedError extends Error {
  constructor(
    readonly refusal: GrowthRefusal,
    readonly problems: readonly GrowthProblem[] = [],
  ) {
    super(
      problems.length
        ? `growth draft refused (${refusal}): ${problems.map((p) => p.message).join('; ')}`
        : `growth draft refused (${refusal})`,
    );
    this.name = 'GrowthDraftRefusedError';
  }
}

const DAY_MS = 86_400_000;

/** What the business covers now: its service area and the trades pages may be for. */
export async function growthCoverage(scope: BusinessScope): Promise<GrowthCoverage> {
  const areas = await readServiceAreas(scope);
  return {
    trades: GROWTH_TRADES,
    areaOf: (place) => {
      const found = coverageOf(areas, place);
      return found.status === 'covered' ? found.area : null;
    },
  };
}

/** One lock per business so two saves cannot both take the last of the three places. */
const lockGrowth = (scope: BusinessScope) =>
  scope.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`growth_drafts:${scope.businessId}`}))`);

/** Close every waiting draft whose fourteen days are up. Returns how many lapsed. */
export async function lapseGrowthDrafts(scope: BusinessScope, now: Date): Promise<number> {
  const due = await scope.tx
    .select({ id: growthDrafts.id })
    .from(growthDrafts)
    .where(
      and(
        eq(growthDrafts.businessId, scope.businessId),
        eq(growthDrafts.state, 'waiting'),
        lte(growthDrafts.lapsesAt, now),
      ),
    );
  for (const { id } of due) {
    await scope.tx
      .update(growthDrafts)
      .set({ state: 'lapsed', decidedAt: now, decidedBy: systemActor('clock') })
      .where(and(eq(growthDrafts.businessId, scope.businessId), eq(growthDrafts.id, id)));
    await appendEvent(scope, {
      type: 'growth_draft.lapsed',
      actor: systemActor('clock'),
      subjectId: id,
      payload: {},
      idempotencyKey: `growth_draft.lapsed:${id}`,
      occurredAt: now,
    });
  }
  return due.length;
}

export interface NewGrowthDraft {
  draft: GrowthDraftInput;
  reason: GrowthReason;
  /** Who drafted it: the Handy agent, `agent:handy`. */
  by: Actor;
  now: Date;
  /** The same draft handed over twice is saved once. */
  idempotencyKey: string;
}

/** Put a draft up for the founder's yes, after the content checks and the limit of three waiting. */
export async function saveGrowthDraft(scope: BusinessScope, input: NewGrowthDraft): Promise<{ id: string }> {
  await lockGrowth(scope);
  await lapseGrowthDrafts(scope, input.now);
  const reason = GrowthReason.parse(input.reason);
  const problems = checkGrowthDraft(input.draft, await growthCoverage(scope));
  if (problems.length) throw new GrowthDraftRefusedError('content', problems);
  const draft = GrowthDraftInput.parse(input.draft);
  if ((await countWaitingGrowthDrafts(scope, input.now)) >= MAX_WAITING_GROWTH_DRAFTS)
    throw new GrowthDraftRefusedError('too_many_waiting');
  const id = randomUUID();
  await appendEvent(scope, {
    type: 'growth_draft.saved',
    actor: input.by,
    subjectId: id,
    payload: { kind: draft.kind },
    idempotencyKey: `growth_draft.saved:${input.idempotencyKey}`,
    occurredAt: input.now,
  });
  await scope.tx.insert(growthDrafts).values({
    id,
    businessId: scope.businessId,
    kind: draft.kind,
    fields: draft.fields,
    reason,
    createdAt: input.now,
    lapsesAt: new Date(input.now.getTime() + GROWTH_DRAFT_LAPSE_DAYS * DAY_MS),
  });
  return { id };
}

export async function countWaitingGrowthDrafts(scope: BusinessScope, now: Date): Promise<number> {
  const [row] = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(growthDrafts)
    .where(
      and(
        eq(growthDrafts.businessId, scope.businessId),
        eq(growthDrafts.state, 'waiting'),
        sql`${growthDrafts.lapsesAt} > ${now}`,
      ),
    );
  return row?.n ?? 0;
}

/** The drafts waiting now, oldest first; a draft past its lapse is not waiting. */
export async function readWaitingGrowthDrafts(scope: BusinessScope, now: Date): Promise<GrowthDraftView[]> {
  const rows = await scope.tx
    .select()
    .from(growthDrafts)
    .where(
      and(
        eq(growthDrafts.businessId, scope.businessId),
        eq(growthDrafts.state, 'waiting'),
        sql`${growthDrafts.lapsesAt} > ${now}`,
      ),
    )
    .orderBy(asc(growthDrafts.createdAt));
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    state: row.state,
    fields: row.fields as GrowthDraftView['fields'],
    reason: row.reason as GrowthDraftView['reason'],
    createdAt: row.createdAt.toISOString(),
    lapsesAt: row.lapsesAt.toISOString(),
    edited: row.originalFields !== null,
  }));
}

type Verdict = Extract<GrowthDraftState, 'approved' | 'changed' | 'rejected'>;

async function decide(
  scope: BusinessScope,
  id: string,
  by: Actor,
  now: Date,
  verdict: Verdict,
  words: string,
  edit?: GrowthDraftInput,
): Promise<void> {
  await lockGrowth(scope);
  await lapseGrowthDrafts(scope, now);
  const [row] = await scope.tx
    .select()
    .from(growthDrafts)
    .where(and(eq(growthDrafts.businessId, scope.businessId), eq(growthDrafts.id, id)))
    .for('update');
  if (!row) throw new GrowthDraftRefusedError('not_found');
  if (row.state !== 'waiting') throw new GrowthDraftRefusedError('not_waiting');
  const rationale = DecisionRationale.parse(words);
  if (edit) {
    if (edit.kind !== row.kind)
      throw new GrowthDraftRefusedError('content', [
        { check: 'shape', message: 'a draft keeps its kind when changed' },
      ]);
    const problems = checkGrowthDraft(edit, await growthCoverage(scope));
    if (problems.length) throw new GrowthDraftRefusedError('content', problems);
  }
  const decisionId = randomUUID();
  await appendEvent(scope, {
    type: 'growth_draft.decided',
    actor: by,
    subjectId: id,
    payload: { decisionId, skill: 'growth', state: verdict },
    idempotencyKey: `growth_draft.decided:${id}`,
    occurredAt: now,
  });
  await scope.tx
    .update(growthDrafts)
    .set({
      state: verdict,
      verdictReason: rationale,
      decidedBy: by,
      decidedAt: now,
      ...(edit ? { fields: edit.fields, originalFields: row.fields } : {}),
    })
    .where(and(eq(growthDrafts.businessId, scope.businessId), eq(growthDrafts.id, id)));
  await appendEvent(scope, {
    type: 'agent.rationale_recorded',
    actor: by,
    subjectId: decisionId,
    payload: { growthDraftId: id },
    idempotencyKey: `agent.rationale_recorded:${decisionId}`,
    occurredAt: now,
  });
  await scope.tx
    .insert(decisionRationales)
    .values({ id: decisionId, businessId: scope.businessId, growthDraftId: id, rationale });
}

/** The founder's yes. The caller has checked `growth.approve`. */
export const approveGrowthDraft = (scope: BusinessScope, id: string, by: Actor, now: Date) =>
  decide(scope, id, by, now, 'approved', 'Approved as the agent drafted it.');

/** The founder edited the words, then approved: checked like any save, recorded as edited. */
export const changeGrowthDraft = (
  scope: BusinessScope,
  id: string,
  edit: GrowthDraftInput,
  by: Actor,
  now: Date,
) => decide(scope, id, by, now, 'changed', 'Approved after the founder changed it.', edit);

/** The founder's no, with the reason they gave. */
export const rejectGrowthDraft = (scope: BusinessScope, id: string, reason: string, by: Actor, now: Date) =>
  decide(scope, id, by, now, 'rejected', reason);
