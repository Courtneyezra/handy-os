/**
 * The one caller of treg (treg.to), the pay-per-call tool service (HAO-2130, part treg-caller). Every call
 * the worker makes to treg goes through `TregCaller.call`: it sends the team's agent token, an
 * `Idempotency-Key` built from job, week and request, and `X-Treg-Route-Max-Cost`, and keeps one row of
 * `treg_calls` with an event in the same transaction: the tool, treg's own charge (`X-Treg-Cost-Micro`),
 * its call id (`X-Treg-Call-Id`) and what came of it. treg is in early access with no uptime promise.
 *
 * - A call that would take the calendar month past `growth.treg_cap_usd` (the charges so far plus the
 *   call's own ceiling) is not sent. The call comes back `stopped` and the founder's panel says so once
 *   (`takeTregStop`).
 * - A refusal treg gives that a retry cannot mend (401, 402 `insufficient_balance` or `route_max_cost`,
 *   403 `funds_required`, 429 `member_spend_cap_reached`) is kept and comes back `stopped`, never retried:
 *   a later call for the same job and week is not sent either, as Google's refusal is kept in
 *   `search-console.ts`.
 * - A failure on treg's or the provider's side (424, any other 429, 5xx, a dropped or timed-out call)
 *   throws `TregProviderError`, so the queue tries again; the retry sends the same key, which treg
 *   answers from its stored answer without charging again.
 *
 * The token is held by the worker alone (`TREG_KEY`); it is not logged, stored or put in an error.
 */
import {
  TREG_CAP_MAX_USD,
  TREG_DEFAULT_CAP_USD,
  TREG_REFUSALS,
  systemActor,
  type TregOutcome,
  type TregRefusal,
  type TregStop,
} from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  writeSetting,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { and, desc, eq, gte, inArray, isNull, lt, ne, sql } from 'drizzle-orm';

const { tregCalls, settings } = schema;

const BASE = 'https://treg.to/call/';
const ACTOR = systemActor('treg');
export const TREG_CAP_SETTING = 'growth.treg_cap_usd';
/** treg waits up to 180 seconds for a provider, and a client that leaves early still pays for the call. */
const TIMEOUT_MS = 200_000;

/** treg or the provider behind it failed; the call may be tried again with the same key. */
export class TregProviderError extends Error {
  constructor(
    readonly status: number | null,
    tool: string,
  ) {
    super(`treg could not answer ${tool} (${status ?? 'no answer'})`);
    this.name = 'TregProviderError';
  }
}

export interface TregRequest {
  /** The queue job asking, such as `growth.maps_rank`. */
  job: string;
  /** The week the job runs for; the month's cap counts by it. */
  runOn: string;
  /** Tells this call from the job's others, and is the same when the call is tried again. */
  request: string;
  /** What is called, for the record; never a person's words. */
  tool: string;
  /** The path after `https://treg.to/call/`. */
  path: string;
  body?: unknown;
  /** The most this call may cost, in US dollars: sent as the route ceiling and counted against the cap. */
  maxCostUsd: number;
  assertCurrent?: (scope: BusinessScope) => Promise<void>;
}

export type TregResult =
  | { kind: 'ok'; json: unknown; chargeMicro: number; callId: string | null }
  | { kind: 'stopped'; reason: 'cap' | 'refused' };

export interface TregCaller {
  call(db: Database, business: { businessId: string }, request: TregRequest): Promise<TregResult>;
}

/** The caller, or null when the token is not set: treg is then off. */
export function tregFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch = fetch,
): TregCaller | null {
  const token = env.TREG_KEY?.trim();
  if (!token) return null;
  return { call: (db, business, request) => callTreg(token, fetchImpl, db, business, request) };
}

/** The refusal a 401, 402, 403 or 429 answer names, or null when it is not one a retry cannot mend. */
function refusalOf(status: number, error: unknown): TregRefusal | null {
  if (status === 401) return 'unauthorized';
  const named = typeof error === 'string' ? error : '';
  const refusal = TREG_REFUSALS.find((name) => name === named);
  if (!refusal) return null;
  if (status === 402 && (refusal === 'insufficient_balance' || refusal === 'route_max_cost')) return refusal;
  if (status === 403 && refusal === 'funds_required') return refusal;
  if (status === 429 && refusal === 'member_spend_cap_reached') return refusal;
  return null;
}

const monthBounds = (runOn: string) => ({
  from: `${runOn.slice(0, 7)}-01`,
  to: new Date(Date.UTC(Number(runOn.slice(0, 4)), Number(runOn.slice(5, 7)), 1)).toISOString().slice(0, 10),
});

/** The cap in US dollars: the setting when it is a number from 0 to the most, else the default. */
export async function tregCapUsd(scope: BusinessScope): Promise<number> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, TREG_CAP_SETTING)));
  const value = row?.value;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= TREG_CAP_MAX_USD
    ? value
    : TREG_DEFAULT_CAP_USD;
}

/** The founder's cap, through the one settings writer. The caller has checked the right to change it. */
export async function setTregCapUsd(
  scope: BusinessScope,
  usd: number,
  by: Parameters<typeof writeSetting>[1]['by'],
  now: Date,
) {
  if (!Number.isFinite(usd) || usd < 0 || usd > TREG_CAP_MAX_USD)
    throw new Error(`the cap is a number of dollars from 0 to ${TREG_CAP_MAX_USD}`);
  return writeSetting(scope, {
    key: TREG_CAP_SETTING,
    value: usd,
    by,
    at: now,
    reason: 'The founder set the monthly cap on treg calls',
  });
}

/** What the month has cost so far, in millionths of a dollar. */
export async function tregMonthSpentMicro(scope: BusinessScope, runOn: string): Promise<number> {
  const { from, to } = monthBounds(runOn);
  const [spent] = await scope.tx
    .select({ micro: sql<number>`coalesce(sum(${tregCalls.chargeMicro}), 0)::bigint` })
    .from(tregCalls)
    .where(
      and(eq(tregCalls.businessId, scope.businessId), gte(tregCalls.runOn, from), lt(tregCalls.runOn, to)),
    );
  return Number(spent?.micro ?? 0);
}

interface Kept {
  outcome: TregOutcome;
  refusal?: TregRefusal;
  status?: number | null;
  chargeMicro?: number;
  callId?: string | null;
}

/**
 * Keeps one call and its event. A stop is marked told when the one before it, whatever the week, was the
 * same stop, so the panel tells a cap or refusal that goes on once.
 */
async function keep(
  scope: BusinessScope,
  request: TregRequest,
  key: string,
  record: Kept,
  now: Date,
): Promise<void> {
  let shownAt: Date | null = null;
  if (record.outcome === 'capped' || record.outcome === 'refused') {
    const [last] = await scope.tx
      .select({ outcome: tregCalls.outcome, refusal: tregCalls.refusal })
      .from(tregCalls)
      .where(and(eq(tregCalls.businessId, scope.businessId), ne(tregCalls.outcome, 'failed')))
      .orderBy(desc(tregCalls.createdAt), desc(tregCalls.runOn))
      .limit(1);
    if (last?.outcome === record.outcome && (last.refusal ?? null) === (record.refusal ?? null))
      shownAt = now;
  }
  const [row] = await scope.tx
    .insert(tregCalls)
    .values({
      businessId: scope.businessId,
      job: request.job,
      runOn: request.runOn,
      tool: request.tool,
      idempotencyKey: key,
      outcome: record.outcome,
      refusal: record.refusal ?? null,
      status: record.status ?? null,
      chargeMicro: record.chargeMicro ?? 0,
      callId: record.callId ?? null,
      shownAt,
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: tregCalls.id });
  if (!row) return;
  await appendEvent(scope, {
    type: 'treg.call',
    actor: ACTOR,
    subjectId: row.id,
    payload: { tool: request.tool, outcome: record.outcome, chargeMicro: record.chargeMicro ?? 0 },
    idempotencyKey: `treg.call:${key}:${record.outcome}`,
    occurredAt: now,
  });
}

async function callTreg(
  token: string,
  fetchImpl: typeof fetch,
  db: Database,
  business: { businessId: string },
  request: TregRequest,
): Promise<TregResult> {
  const key = `${request.job}:${request.runOn}:${request.request}`;
  const ceilingMicro = Math.ceil(request.maxCostUsd * 1_000_000);
  const now = new Date();
  const before = await withBusiness(db, business, async (scope) => {
    const [stopped] = await scope.tx
      .select({ outcome: tregCalls.outcome })
      .from(tregCalls)
      .where(
        and(
          eq(tregCalls.businessId, scope.businessId),
          eq(tregCalls.job, request.job),
          eq(tregCalls.runOn, request.runOn),
          inArray(tregCalls.outcome, ['capped', 'refused']),
        ),
      )
      .limit(1);
    if (stopped) return stopped.outcome === 'capped' ? ('cap' as const) : ('refused' as const);
    const capMicro = Math.round((await tregCapUsd(scope)) * 1_000_000);
    if ((await tregMonthSpentMicro(scope, request.runOn)) + ceilingMicro <= capMicro) return null;
    await request.assertCurrent?.(scope);
    await keep(scope, request, key, { outcome: 'capped' }, now);
    return 'cap' as const;
  });
  if (before) return { kind: 'stopped', reason: before };

  let response: Response;
  try {
    response = await fetchImpl(`${BASE}${request.path}`, {
      method: request.body === undefined ? 'GET' : 'POST',
      headers: {
        'x-treg-token': token,
        'idempotency-key': key,
        'x-treg-route-max-cost': String(request.maxCostUsd),
        ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    await withBusiness(db, business, (scope) => keep(scope, request, key, { outcome: 'failed' }, now));
    throw new TregProviderError(null, request.tool);
  }
  const chargeMicro = Math.max(0, Math.trunc(Number(response.headers.get('x-treg-cost-micro')) || 0));
  const callId = response.headers.get('x-treg-call-id');
  const status = response.status;
  if (response.ok) {
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      json = null;
    }
    await withBusiness(db, business, async (scope) => {
      await request.assertCurrent?.(scope);
      await keep(scope, request, key, { outcome: 'ok', status, chargeMicro, callId }, now);
    });
    return { kind: 'ok', json, chargeMicro, callId };
  }
  const answer = (await response.json().catch(() => null)) as { error?: unknown } | null;
  const refusal = refusalOf(status, answer?.error);
  if (refusal) {
    await withBusiness(db, business, async (scope) => {
      await request.assertCurrent?.(scope);
      await keep(scope, request, key, { outcome: 'refused', refusal, status }, now);
    });
    return { kind: 'stopped', reason: 'refused' };
  }
  // A billed failure keeps its charge in the month's figure; treg replays it free on a retry.
  await withBusiness(db, business, (scope) =>
    keep(scope, request, key, { outcome: 'failed', status, chargeMicro, callId }, now),
  );
  if (status === 424 || status === 429 || status >= 500) throw new TregProviderError(status, request.tool);
  throw new Error(`treg refused ${request.tool} (${status}) for a reason no retry mends`);
}

/**
 * The latest stop treg calls ran into that the founder has not been told: returns it and marks it told in
 * the same transaction, so a second look finds nothing.
 */
export async function takeTregStop(
  scope: BusinessScope,
  by: Parameters<typeof appendEvent>[1]['actor'],
  now: Date,
): Promise<TregStop | null> {
  const [latest] = await scope.tx
    .select({ outcome: tregCalls.outcome })
    .from(tregCalls)
    .where(and(eq(tregCalls.businessId, scope.businessId), ne(tregCalls.outcome, 'failed')))
    .orderBy(desc(tregCalls.createdAt), desc(tregCalls.runOn))
    .limit(1);
  // A call answered since the stop means treg works again: there is nothing to tell.
  if (latest?.outcome !== 'capped' && latest?.outcome !== 'refused') return null;
  const rows = await scope.tx
    .update(tregCalls)
    .set({ shownAt: now })
    .where(
      and(
        eq(tregCalls.businessId, scope.businessId),
        inArray(tregCalls.outcome, ['capped', 'refused']),
        isNull(tregCalls.shownAt),
      ),
    )
    .returning({
      id: tregCalls.id,
      at: tregCalls.createdAt,
      outcome: tregCalls.outcome,
      refusal: tregCalls.refusal,
    });
  for (const row of rows)
    await appendEvent(scope, {
      type: 'treg.stop_shown',
      actor: by,
      subjectId: row.id,
      payload: { refusal: row.refusal },
      idempotencyKey: `treg.stop_shown:${row.id}`,
      occurredAt: now,
    });
  const newest = [...rows].sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  return newest
    ? {
        at: newest.at.toISOString(),
        reason: newest.outcome === 'capped' ? 'cap' : 'refused',
        refusal: newest.refusal,
      }
    : null;
}
