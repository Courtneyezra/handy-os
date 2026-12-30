/**
 * The autonomy ladder (PRD.md requirement 27 and section 8; EVALS.md sections 5 and 8): per action
 * an agent decides, and per segment, its recorded level, read from the decision log.
 *
 * `readLadderDecisions` is the query: every `agent.decided` on a case in the business, with the
 * latest `agent.decision_reviewed` on it, and the segment it falls in (the decision's own
 * `category` argument, else the category of the first line on the job's latest quote, else none).
 * The arithmetic over that list (agreement, unedited and edit rates, approval time, whether
 * promotion holds) is @handy-os/domain's, the same functions the eval harness reads.
 *
 * A level lives in a `settings` row (`autonomy.level:<action>:<segment or *>`), written by the one
 * settings writer with
 * `setting.changed` and `autonomy.level_changed` in one transaction; with no row an action records
 * its launch level (`LAUNCH_AUTONOMY`). An explicit global setting caps segment levels. Promotion
 * to auto requires the decision-log threshold; returning from never to approve does not. Neither
 * may exceed the global cap or promote an action whose launch level is never (PRD.md section 7).
 * A person may always demote.
 * The all-categories row can also be promoted above launch (approve to auto) by the founder once the
 * action's last 100 reviewed decisions across named job categories meet the same threshold, for an
 * action too rare in any one category (never-agentic actions and catalogue auto-send excepted).
 * Categories with no row of their own then ride it; a case with no category stays at launch. A
 * regression writes the category's own row at approve, which the pooled level does not lift.
 * A regression demotes on its own: a review that rejects a decision, or marks it high severity, on
 * an action at auto moves that action in that segment to approve in the review's transaction.
 */
import { randomUUID } from 'node:crypto';
import {
  AUTONOMY_LEVELS,
  autonomySettingKey,
  CLOSED_AT_APPROVE,
  FIXED_LEVEL_ACTIONS,
  launchAutonomy,
  LAUNCH_AUTONOMY,
  type Actor,
  type AutonomyChangeCause,
  type AutonomyLevel,
  type EventPayload,
} from '@handy-os/contracts';
import {
  isRegression,
  ladderMetrics,
  PROMOTION,
  promotionHolds,
  type LadderDecision,
  type LadderMetrics,
  SKU_AUTO_SEND_ACTION,
  SKU_AUTO_SEND_REVIEWED_CASES,
  skuSegment,
} from '@handy-os/domain';
import { appendEvent, schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { and, asc, desc, eq, inArray, like, sql } from 'drizzle-orm';

const { caseFiles, events, quoteLines, quoteVersions, quotes, settings } = schema;

/** One decision as the ladder reads it: the shape of `AgentDecision` in @handy-os/evals. */
export interface LadderEntry extends LadderDecision {
  decisionId: string;
  eventId: string;
  caseId: string;
  agent: string;
  autonomyLevel: AutonomyLevel;
  tags: string[];
  reviewSample: boolean;
}

/** A segment is a category word, or none. */
const SEGMENT = /^[a-z][a-z0-9_]*$/;

/**
 * Every decision on a case in this business, oldest first, each with its latest verdict and its
 * segment. `since` keeps the decisions made from then on.
 */
export async function readLadderDecisions(
  scope: BusinessScope,
  o: { since?: Date } = {},
): Promise<LadderEntry[]> {
  const rows = await scope.tx
    .select({
      id: events.id,
      type: events.type,
      subjectId: events.subjectId,
      jobId: events.jobId,
      payload: events.payload,
      occurredAt: events.occurredAt,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectTable, 'case_files'),
        inArray(events.type, ['agent.decided', 'agent.decision_reviewed']),
      ),
    )
    .orderBy(asc(events.seq));
  const reviews = new Map<string, { payload: EventPayload<'agent.decision_reviewed'>; at: Date }>();
  for (const row of rows)
    if (row.type === 'agent.decision_reviewed') {
      const payload = row.payload as EventPayload<'agent.decision_reviewed'>;
      reviews.set(payload.decisionEventId, { payload, at: row.occurredAt });
    }
  const decided = rows.filter(
    (row) => row.type === 'agent.decided' && (!o.since || row.occurredAt.getTime() >= o.since.getTime()),
  );
  const segments = await caseSegments(scope, [...new Set(decided.map((row) => row.subjectId))]);
  return decided.map((row) => {
    const payload = row.payload as EventPayload<'agent.decided'>;
    const review = reviews.get(row.id);
    const own = payload.arguments.category;
    return {
      decisionId: payload.decisionId,
      eventId: row.id,
      caseId: row.subjectId,
      agent: payload.agent,
      action: payload.action,
      autonomyLevel: payload.autonomy,
      segment: typeof own === 'string' && SEGMENT.test(own) ? own : (segments.get(row.subjectId) ?? null),
      decidedAt: row.occurredAt.toISOString(),
      verdict: review?.payload.verdict ?? 'unreviewed',
      reviewedAt: review ? review.at.toISOString() : null,
      highSeverity: review?.payload.highSeverity ?? false,
      tags: review?.payload.tags ?? [],
      reviewSample: payload.action === SKU_AUTO_SEND_ACTION && payload.arguments.reviewSample === true,
    };
  });
}

/**
 * The segment a decision on this case is filed under now, the same reading as `readLadderDecisions`:
 * what the lead agent's turn reads an action's level in (`autonomyLevel`) at decision time.
 */
export async function caseSegment(scope: BusinessScope, caseFileId: string): Promise<string | null> {
  return (await caseSegments(scope, [caseFileId])).get(caseFileId) ?? null;
}

/** Each case's segment: the category of the first line on its job's latest quote version. */
async function caseSegments(scope: BusinessScope, caseFileIds: string[]): Promise<Map<string, string>> {
  if (!caseFileIds.length) return new Map();
  const files = await scope.tx
    .select({ id: caseFiles.id, jobId: caseFiles.jobId })
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), inArray(caseFiles.id, caseFileIds)));
  const jobIds = [...new Set(files.flatMap((f) => (f.jobId ? [f.jobId] : [])))];
  if (!jobIds.length) return new Map();
  const lines = await scope.tx
    .select({ jobId: quotes.jobId, category: quoteLines.category })
    .from(quoteLines)
    .innerJoin(
      quoteVersions,
      and(
        eq(quoteVersions.businessId, quoteLines.businessId),
        eq(quoteVersions.id, quoteLines.quoteVersionId),
      ),
    )
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(and(eq(quoteLines.businessId, scope.businessId), inArray(quotes.jobId, jobIds)))
    .orderBy(desc(quoteVersions.versionNo), asc(quoteLines.position));
  const byJob = new Map<string, string>();
  for (const line of lines) if (!byJob.has(line.jobId)) byJob.set(line.jobId, line.category);
  const out = new Map<string, string>();
  for (const f of files) {
    const category = f.jobId ? byJob.get(f.jobId) : undefined;
    if (category) out.set(f.id, category);
  }
  return out;
}

interface LevelRow {
  id: string;
  level: AutonomyLevel;
}

const isLevel = (value: unknown): value is AutonomyLevel =>
  typeof value === 'string' && (AUTONOMY_LEVELS as readonly string[]).includes(value);

async function levelRow(scope: BusinessScope, key: string): Promise<LevelRow | null> {
  const [row] = await scope.tx
    .select({ id: settings.id, value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, key)));
  return row && isLevel(row.value) ? { id: row.id, level: row.value } : null;
}

/**
 * `pooled` is whether the all-categories row is a qualified pooled promotion (`pooledActions`).
 * Only then does a category without a row of its own ride it, and a case with no category, which
 * is no job category, stays at the launch level. A saved wildcard above launch that no founder
 * promotion recorded is never read as a level, so it keeps its old meaning: a cap from below.
 */
const resolvedLevel = (
  action: string,
  segment: string | null,
  own: AutonomyLevel | undefined,
  global: AutonomyLevel | undefined,
  pooled = false,
): AutonomyLevel => {
  // A fixed action reads its fixed level whatever is stored: nothing here moves it.
  if (FIXED_LEVEL_ACTIONS.includes(action)) return launchAutonomy(action);
  return ((): AutonomyLevel => {
    if (segment === null) return pooled ? launchAutonomy(action) : (global ?? launchAutonomy(action));
    const local = own ?? (pooled && global ? global : launchAutonomy(action));
    return global !== undefined && RANK[global] < RANK[local] ? global : local;
  })();
};

/** Whether the founder's yes on every use of the action is permanent: no promotion exists for it. */
export const isClosedAtApprove = (action: string): boolean => CLOSED_AT_APPROVE.includes(action);

/**
 * An action pooling is open to: one named in `LAUNCH_AUTONOMY` that starts at approve (the only
 * level a lift to auto exists from) and is not the per-catalogue-item auto-send. Logged outcomes
 * such as `turn.*` and `send_message.refused` are not named there, so they never pool. The one
 * rule the picker, the counts and the command share. Being named is not itself enforcement: an
 * approve-first action must also read its level through `autonomyLevel` where it runs, as the lead
 * agent's tools and catalogue quoting do for theirs.
 */
export const poolable = (action: string): boolean =>
  Object.hasOwn(LAUNCH_AUTONOMY, action) &&
  launchAutonomy(action) === 'approve' &&
  !isClosedAtApprove(action) &&
  action !== SKU_AUTO_SEND_ACTION;

/**
 * Whether the all-categories row of an action stands as a pooled level: it is `auto` above the
 * action's launch level, and the founder's promotion over the pooled log is its latest recorded
 * change. Read from that setting's own latest change, so a saved `auto` nobody promoted is not one.
 */
async function poolStands(scope: BusinessScope, action: string, row: LevelRow | null): Promise<boolean> {
  if (!poolable(action) || row?.level !== 'auto') return false;
  const [latest] = await scope.tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectTable, 'settings'),
        eq(events.subjectId, row.id),
        eq(events.type, 'autonomy.level_changed'),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  const change = latest?.payload as EventPayload<'autonomy.level_changed'> | undefined;
  return change?.cause === 'promoted' && change.to === 'auto';
}

const promotionCapReason = (
  action: string,
  segment: string,
  level: AutonomyLevel,
  global: AutonomyLevel | undefined,
): string | null => {
  const next = AUTONOMY_LEVELS[RANK[level] + 1];
  return next && resolvedLevel(action, segment, next, global) !== next
    ? 'Capped by the business-wide level'
    : null;
};

export async function autonomyLevel(
  scope: BusinessScope,
  action: string,
  segment: string | null,
): Promise<AutonomyLevel> {
  const own = segment ? await levelRow(scope, autonomySettingKey(action, segment)) : null;
  const globalRow = await levelRow(scope, autonomySettingKey(action, null));
  const global = globalRow?.level;
  const pooled = await poolStands(scope, action, globalRow);
  return resolvedLevel(action, segment, own?.level, global, pooled);
}

/** The all-categories row's own level, as the founder's controls move it. */
async function wildcardLevel(scope: BusinessScope, action: string): Promise<AutonomyLevel> {
  return (await levelRow(scope, autonomySettingKey(action, null)))?.level ?? launchAutonomy(action);
}

/** Every level a person or a regression has set, by setting key. */
async function setLevels(scope: BusinessScope): Promise<Map<string, AutonomyLevel>> {
  const rows = await scope.tx
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), like(settings.key, 'autonomy.level:%')));
  return new Map(rows.flatMap((row) => (isLevel(row.value) ? [[row.key, row.value] as const] : [])));
}

export class AutonomyChangeRefusedError extends Error {
  constructor(
    readonly code:
      | 'never_agentic'
      | 'closed_at_approve'
      | 'fixed_level'
      | 'promotion_not_held'
      | 'already_there'
      | 'not_a_segment'
      | 'capped_by_global',
    readonly reason: string,
  ) {
    super(`${code}: ${reason}`);
    this.name = 'AutonomyChangeRefusedError';
  }
}

const RANK: Record<AutonomyLevel, number> = { never: 0, approve: 1, auto: 2 };

/** The business-wide level sits under the action's launch level, so a person may lift it a rung. */
const canLiftGlobal = (action: string, level: AutonomyLevel): boolean =>
  RANK[level] < RANK[launchAutonomy(action)];

export async function lockAutonomy(
  scope: BusinessScope,
  action: string,
  segment: string | null,
): Promise<void> {
  const all = `${scope.businessId}:${autonomySettingKey(action, null)}`;
  if (segment === null) {
    await scope.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${all}, 0))`);
  } else {
    await scope.tx.execute(sql`select pg_advisory_xact_lock_shared(hashtextextended(${all}, 0))`);
    const key = `${scope.businessId}:${autonomySettingKey(action, segment)}`;
    await scope.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
  }
}

async function writeLevel(
  scope: BusinessScope,
  change: {
    action: string;
    segment: string | null;
    from: AutonomyLevel;
    to: AutonomyLevel;
    cause: AutonomyChangeCause;
    by: Actor;
    at?: Date;
  },
): Promise<void> {
  const at = change.at ?? new Date();
  const { settingId: id } = await writeSetting(scope, {
    key: autonomySettingKey(change.action, change.segment),
    value: change.to,
    by: change.by,
    at,
  });
  const stamp = randomUUID();
  await appendEvent(scope, {
    type: 'autonomy.level_changed',
    actor: change.by,
    subjectId: id,
    payload: {
      action: change.action,
      segment: change.segment,
      from: change.from,
      to: change.to,
      cause: change.cause,
    },
    idempotencyKey: `autonomy.level_changed:${id}:${stamp}`,
    occurredAt: at,
  });
}

export interface LadderChange {
  action: string;
  /** Null is every segment. */
  segment: string | null;
  by: Actor;
  at?: Date;
}

const checkSegment = (segment: string | null) => {
  if (segment !== null && !SEGMENT.test(segment))
    throw new AutonomyChangeRefusedError('not_a_segment', `${segment} is not a segment`);
};

/**
 * A person moves a concrete segment one rung up within the global cap. Promotion to auto requires
 * the decision-log threshold; returning to approve does not. Never-agentic actions are refused.
 *
 * With no segment the person lifts the business-wide level one rung, and only back towards the
 * action's launch level: it undoes a business-wide demotion (approval mode switched off again), so
 * it needs no threshold. Above its launch level the all-categories row is lifted only over the
 * pooled log (the last 100 reviewed cases across named job categories), and never for a never
 * action or the per-catalogue-item auto-send; otherwise promotion is per segment.
 */
export async function promoteAction(
  scope: BusinessScope,
  change: LadderChange,
): Promise<{ from: AutonomyLevel; to: AutonomyLevel }> {
  checkSegment(change.segment);
  if (launchAutonomy(change.action) === 'never')
    throw new AutonomyChangeRefusedError('never_agentic', `${change.action} is never agentic`);
  if (isClosedAtApprove(change.action))
    throw new AutonomyChangeRefusedError(
      'closed_at_approve',
      `${change.action} stays at approve: the founder says yes to every draft`,
    );
  // Refused before any stored level is read: a saved lower level must not turn into a promotion that cannot take effect.
  if (FIXED_LEVEL_ACTIONS.includes(change.action))
    throw new AutonomyChangeRefusedError(
      'fixed_level',
      `${change.action} has a fixed level; growth drafting is switched in Founder settings`,
    );
  if (change.segment === null) {
    await lockAutonomy(scope, change.action, null);
    const from = await wildcardLevel(scope, change.action);
    // A saved `auto` that no founder promotion recorded lifts no category; the founder may still
    // qualify it over the pooled log without first holding the action back.
    const unqualified =
      from === 'auto' &&
      poolable(change.action) &&
      !(await poolStands(
        scope,
        change.action,
        await levelRow(scope, autonomySettingKey(change.action, null)),
      ));
    if (from === 'auto' && !unqualified)
      throw new AutonomyChangeRefusedError('already_there', `${change.action} is at auto`);
    const to = unqualified ? 'auto' : AUTONOMY_LEVELS[RANK[from] + 1]!;
    if (unqualified || !canLiftGlobal(change.action, from)) {
      // Above launch the all-categories row is lifted only over the pooled decision log; the
      // catalogue auto-send action reads per catalogue item, which no pool stands in for.
      if (!poolable(change.action))
        throw new AutonomyChangeRefusedError('not_a_segment', 'Promotion requires a concrete segment');
      const check = promotionHolds(await readLadderDecisions(scope), {
        action: change.action,
        segment: null,
      });
      if (!check.holds) throw new AutonomyChangeRefusedError('promotion_not_held', check.reason);
    }
    await writeLevel(scope, { ...change, from, to, cause: 'promoted' });
    return { from, to };
  }
  await lockAutonomy(scope, change.action, change.segment);
  const from = await autonomyLevel(scope, change.action, change.segment);
  if (from === 'auto') throw new AutonomyChangeRefusedError('already_there', `${change.action} is at auto`);
  const global = (await levelRow(scope, autonomySettingKey(change.action, null)))?.level;
  const capReason = promotionCapReason(change.action, change.segment, from, global);
  if (capReason) throw new AutonomyChangeRefusedError('capped_by_global', capReason);
  const to = AUTONOMY_LEVELS[RANK[from] + 1]!;
  if (to === 'auto') {
    const check = promotionHolds(await readLadderDecisions(scope), {
      action: change.action,
      segment: change.segment,
      ...(change.action === SKU_AUTO_SEND_ACTION
        ? { consecutiveReviewed: SKU_AUTO_SEND_REVIEWED_CASES }
        : {}),
    });
    if (!check.holds) throw new AutonomyChangeRefusedError('promotion_not_held', check.reason);
  }
  await writeLevel(scope, { ...change, from, to, cause: 'promoted' });
  return { from, to };
}

/** A person moves an action one rung down. Always allowed, down to never. */
export async function demoteAction(
  scope: BusinessScope,
  change: LadderChange,
): Promise<{ from: AutonomyLevel; to: AutonomyLevel }> {
  checkSegment(change.segment);
  if (FIXED_LEVEL_ACTIONS.includes(change.action))
    throw new AutonomyChangeRefusedError(
      'fixed_level',
      `${change.action} has a fixed level; growth drafting is switched in Founder settings`,
    );
  await lockAutonomy(scope, change.action, change.segment);
  const from =
    change.segment === null
      ? await wildcardLevel(scope, change.action)
      : await autonomyLevel(scope, change.action, change.segment);
  if (from === 'never') throw new AutonomyChangeRefusedError('already_there', `${change.action} is at never`);
  const to = AUTONOMY_LEVELS[RANK[from] - 1]!;
  await writeLevel(scope, { ...change, from, to, cause: 'demoted' });
  return { from, to };
}

/**
 * Demote on a regression: a decision reviewed as rejected or high severity, on an action at auto in
 * its segment, moves that action in that segment to approve. Returns whether it moved.
 */
export async function demoteOnRegression(
  scope: BusinessScope,
  decision: Pick<LadderEntry, 'action' | 'segment' | 'verdict' | 'highSeverity'>,
  by: Actor,
  at?: Date,
): Promise<boolean> {
  if (FIXED_LEVEL_ACTIONS.includes(decision.action)) return false;
  const rollingRegression =
    decision.action === SKU_AUTO_SEND_ACTION &&
    decision.segment !== null &&
    !promotionHolds(await readLadderDecisions(scope), {
      action: decision.action,
      segment: decision.segment,
      consecutiveReviewed: SKU_AUTO_SEND_REVIEWED_CASES,
    }).holds;
  if (!isRegression(decision) && !rollingRegression) return false;
  await lockAutonomy(scope, decision.action, decision.segment);
  const from = await autonomyLevel(scope, decision.action, decision.segment);
  if (from !== 'auto') return false;
  await writeLevel(scope, {
    action: decision.action,
    segment: decision.segment,
    from,
    to: 'approve',
    cause: 'auto_demoted',
    by,
    ...(at ? { at } : {}),
  });
  return true;
}

export interface LadderRung extends LadderMetrics {
  segmentLabel?: string;
  /**
   * Where the effective level comes from: the category's own row, the pooled all-categories level
   * a category rides while it has no row, a business-wide level that caps it or holds it, or the
   * launch level with nothing recorded.
   */
  levelSource: 'category' | 'pooled' | 'business_wide' | 'launch';
  /**
   * Reviewed cases counted toward the promotion window of `of` cases, and whose cases they are:
   * this category's own, or pooled across named job categories. Absent where no promotion path
   * by count exists (never-agentic actions and catalogue auto-send's every-item row).
   */
  toward?: { reviewed: number; of: number; scope: 'category' | 'pooled' | 'catalogue_item' };
  level: AutonomyLevel;
  launchLevel: AutonomyLevel;
  promotion: { holds: boolean; reason: string };
  /** Whether a person could promote it now. */
  canPromote: boolean;
  canDemote: boolean;
}

/**
 * The ladder as the console shows it: one rung per action at launch and per action the log has
 * seen, for every segment and for each segment the log has seen it in.
 */
export async function readLadder(scope: BusinessScope): Promise<LadderRung[]> {
  const decisions = await readLadderDecisions(scope);
  const skus = await scope.tx
    .select({ id: schema.skus.id, name: schema.skus.name })
    .from(schema.skus)
    .where(and(eq(schema.skus.businessId, scope.businessId), eq(schema.skus.kind, 'service')));
  const skuLabels = new Map(skus.map((s) => [skuSegment(s.id), s.name]));
  const levels = await setLevels(scope);
  const pooled = new Set<string>();
  for (const [key, value] of levels)
    if (key.endsWith(':*') && value === 'auto') {
      const action = key.split(':')[1]!;
      if (await poolStands(scope, action, await levelRow(scope, key))) pooled.add(action);
    }
  const pairs = new Map<string, { action: string; segment: string | null }>();
  const add = (action: string, segment: string | null) =>
    pairs.set(autonomySettingKey(action, segment), { action, segment });
  for (const action of Object.keys(LAUNCH_AUTONOMY)) add(action, null);
  for (const d of decisions) {
    add(d.action, null);
    if (d.segment) add(d.action, d.segment);
  }
  for (const key of levels.keys()) {
    const [, action, segment] = key.split(':');
    if (action && segment) add(action, segment === '*' ? null : segment);
  }
  return [...pairs.values()]
    .sort((a, b) => a.action.localeCompare(b.action) || (a.segment ?? '').localeCompare(b.segment ?? ''))
    .map(({ action, segment }) => {
      const scoped = segment !== null ? { segment } : {};
      const global = levels.get(autonomySettingKey(action, null));
      const own = segment === null ? undefined : levels.get(autonomySettingKey(action, segment));
      const isPooled = global === 'auto' && pooled.has(action);
      // A pooled wildcard row shows its own level; a case with no category stays at launch.
      const level =
        segment === null
          ? FIXED_LEVEL_ACTIONS.includes(action)
            ? launchAutonomy(action)
            : (global ?? launchAutonomy(action))
          : resolvedLevel(action, segment, own, global, isPooled);
      const launchLevel = launchAutonomy(action);
      const uncapped = segment === null ? level : (own ?? (isPooled ? global! : launchLevel));
      const levelSource: LadderRung['levelSource'] =
        level !== uncapped || (segment === null && global !== undefined && !isPooled)
          ? 'business_wide'
          : segment !== null && own !== undefined
            ? 'category'
            : isPooled
              ? 'pooled'
              : 'launch';
      const capReason = segment === null ? null : promotionCapReason(action, segment, level, global);
      const window =
        action === SKU_AUTO_SEND_ACTION ? SKU_AUTO_SEND_REVIEWED_CASES : PROMOTION.consecutiveReviewed;
      // The one reading of the promotion window, reused for eligibility and for the count shown.
      const counts = launchAutonomy(action) !== 'never' && (segment !== null || poolable(action));
      const check = counts
        ? promotionHolds(decisions, { action, segment, consecutiveReviewed: window })
        : null;
      const unqualified = segment === null && level === 'auto' && poolable(action) && !isPooled;
      const poolPromotable =
        segment === null &&
        poolable(action) &&
        check !== null &&
        (level !== 'auto' || unqualified) &&
        !canLiftGlobal(action, level);
      const fixed = FIXED_LEVEL_ACTIONS.includes(action);
      const promotion = fixed
        ? {
            holds: false,
            reason:
              'Fixed: the founder approves every draft. Growth drafting is switched in Founder settings',
          }
        : segment === null
          ? canLiftGlobal(action, level)
            ? { holds: true, reason: 'Held business-wide; the founder can lift it back a rung' }
            : poolPromotable
              ? check
              : {
                  holds: false,
                  reason:
                    launchLevel === 'never'
                      ? `${action} is never agentic`
                      : action === SKU_AUTO_SEND_ACTION
                        ? 'Promoted one catalogue item at a time'
                        : level === 'auto'
                          ? 'Already at auto'
                          : 'Promotion requires a concrete segment',
                }
          : capReason
            ? { holds: false, reason: capReason }
            : check!;
      return {
        ...ladderMetrics(decisions, { action, ...scoped }),
        levelSource,
        ...(check
          ? {
              toward: {
                reviewed: check.reviewedCases,
                of: window,
                scope:
                  segment === null
                    ? 'pooled'
                    : action === SKU_AUTO_SEND_ACTION
                      ? 'catalogue_item'
                      : 'category',
              },
            }
          : {}),
        segment,
        ...(action === SKU_AUTO_SEND_ACTION && segment && skuLabels.has(segment)
          ? { segmentLabel: skuLabels.get(segment)! }
          : {}),
        level,
        launchLevel,
        promotion,
        ...(fixed ? { fixed: true } : {}),
        canPromote: fixed
          ? false
          : segment === null
            ? canLiftGlobal(action, level) || (poolPromotable && promotion.holds)
            : !capReason &&
              launchLevel !== 'never' &&
              level !== 'auto' &&
              (level === 'never' || promotion.holds),
        canDemote: !fixed && level !== 'never',
      };
    });
}
