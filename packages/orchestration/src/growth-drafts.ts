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
  holdsTrade,
  GROWTH_DRAFT_LAPSE_DAYS,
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
import { appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { vettedHandymen } from '@handy-os/scheduling';
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';
import { readServiceAreas } from '@handy-os/desk';

const { growthDrafts, decisionRationales, jobs } = schema;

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
/** How many ids one query binds; the database allows far fewer than a large figure can list. */
export const BIND_BATCH = 1000;

/**
 * What the business covers now: its service area as it set it, and the trades somebody cleared to
 * take work today holds, the same read the welcome gift makes.
 */
export async function growthCoverage(scope: BusinessScope, now: Date): Promise<GrowthCoverage> {
  const areas = await readServiceAreas(scope);
  const held = (await vettedHandymen(scope, now)).map((handyman) => handyman.skills);
  return { areas, coversTrade: (trade) => held.some((skills) => holdsTrade(skills, trade)) };
}

/** One lock per business so two saves cannot both take the last of the three places. */
const lockGrowth = (scope: BusinessScope) =>
  scope.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`growth_drafts:${scope.businessId}`}))`);

const LAPSER = systemActor('clock');

/**
 * The one lapse transition: it writes only while the draft is still waiting and due, and records the
 * event only when it did. A save, a verdict, the sweep and the queue's clock can overlap on one draft;
 * the loser finds nothing to update and does nothing, so no overlap fails an unrelated request.
 */
async function lapseOne(scope: BusinessScope, id: string, now: Date): Promise<boolean> {
  const moved = await scope.tx
    .update(growthDrafts)
    .set({ state: 'lapsed', decidedAt: now, decidedBy: LAPSER })
    .where(
      and(
        eq(growthDrafts.businessId, scope.businessId),
        eq(growthDrafts.id, id),
        eq(growthDrafts.state, 'waiting'),
        lte(growthDrafts.lapsesAt, now),
      ),
    )
    .returning({ id: growthDrafts.id });
  if (!moved.length) return false;
  await appendEvent(scope, {
    type: 'growth_draft.lapsed',
    actor: LAPSER,
    subjectId: id,
    payload: {},
    idempotencyKey: `growth_draft.lapsed:${id}`,
    occurredAt: now,
  });
  return true;
}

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
  return lapseListedGrowthDrafts(
    scope,
    due.map((row) => row.id),
    now,
  );
}

/**
 * Lapse the listed drafts that are still waiting and due. The list may be stale by the time it is
 * used (the queue's clock can have lapsed one meanwhile): such a draft is skipped, not failed.
 */
export async function lapseListedGrowthDrafts(
  scope: BusinessScope,
  ids: readonly string[],
  now: Date,
): Promise<number> {
  let lapsed = 0;
  for (const id of ids) if (await lapseOne(scope, id, now)) lapsed += 1;
  return lapsed;
}

/**
 * The queue's clock for one draft, run at its deadline with no other write needed: it lapses the
 * draft if it is still waiting and due. A draft already answered, or not yet due, is left alone.
 */
export async function lapseGrowthDraft(
  scope: BusinessScope,
  id: string,
  now: Date,
): Promise<'lapsed' | 'unchanged'> {
  return (await lapseOne(scope, id, now)) ? 'lapsed' : 'unchanged';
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
  const problems = checkGrowthDraft(input.draft, await growthCoverage(scope, input.now));
  if (problems.length) throw new GrowthDraftRefusedError('content', problems);
  const draft = GrowthDraftInput.parse(input.draft);
  const backing = [...new Set(reason.figures.flatMap((figure) => figure.jobIds))];
  // In batches: a figure may list every job it counts, and one query holds only so many bind values.
  let found = 0;
  for (let i = 0; i < backing.length; i += BIND_BATCH) {
    const rows = await scope.tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, backing.slice(i, i + BIND_BATCH))));
    found += rows.length;
  }
  if (found !== backing.length)
    throw new GrowthDraftRefusedError('content', [
      { check: 'shape', message: 'a figure names a job that is not this business’s' },
    ]);
  if ((await countWaitingGrowthDrafts(scope, input.now)) >= MAX_WAITING_GROWTH_DRAFTS)
    throw new GrowthDraftRefusedError('too_many_waiting');
  const id = randomUUID();
  const lapsesAt = new Date(input.now.getTime() + GROWTH_DRAFT_LAPSE_DAYS * DAY_MS);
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
    lapsesAt,
  });
  await enqueueJob(
    scope,
    {
      type: 'growth.draft_lapse',
      payload: { draftId: id },
      dedupeKey: `growth.draft_lapse:${id}`,
      runAt: lapsesAt,
    },
    input.now,
  );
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
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
    throw new GrowthDraftRefusedError('not_found');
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
    const problems = checkGrowthDraft(edit, await growthCoverage(scope, now));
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
