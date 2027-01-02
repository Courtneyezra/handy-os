/**
 * The one caller of treg (treg.to), the pay-per-call tool service (HAO-2130, part treg-caller). Every call
 * the worker makes to treg goes through `TregCaller.call`: it sends the team's agent token, an
 * `Idempotency-Key` built from job, week and request, and `X-Treg-Route-Max-Cost`, and keeps one row of
 * `treg_calls` for each send, with an event in the same transaction as each change of it: the tool, the
 * charge (`X-Treg-Cost-Micro`), its call id (`X-Treg-Call-Id`) and what came of it. treg is in early access
 * with no uptime promise.
 *
 * - Spend is reserved before a call is sent. Under a lock on the business, the month's charges (every row
 *   made this month) plus the call's own ceiling must fit under `growth.treg_cap_usd`, else the call is not
 *   sent, is kept as `capped` and comes back `stopped`; otherwise its row is written `reserved` at the
 *   ceiling in the same transaction, so a second call cannot spend the same room. An answer replaces the
 *   ceiling with the charge it names, in the month the call was sent.
 * - No bill is reconciled afterwards. A call whose outcome is uncertain (the answer was lost, timed out, was
 *   cut short or was not JSON, or came from a gateway that is not treg) is `held` at its ceiling in the
 *   month it was sent and is never sent again by itself: the job's week stops, comes back `stopped` as
 *   `uncertain`, and the panel says so. Only a call proven never to have been sent, a refused connection or
 *   an address that did not resolve, is a `failed` row that costs nothing and throws `TregProviderError` so
 *   the queue tries again. A call sent again under a key treg has answered is a row of its own at the charge
 *   that answer names.
 * - A refusal treg gives that a retry cannot mend (401; 402 `insufficient_balance` or `route_max_cost`; 403
 *   `funds_required`; 429 `member_spend_cap_reached`), read only from a JSON body, is kept and comes back
 *   `stopped`, never retried: a later call for the same job and week is not sent either, as Google's refusal
 *   is kept in `search-console.ts`.
 * - A failure treg itself answered (424, any other 429, 5xx, with its own call id or charge headers) is a
 *   `failed` row at the charge named, and throws `TregProviderError` so the queue tries again with the same
 *   key.
 * - A redirect is never followed: the token would go with it. It is kept as a failure.
 * - A read of something that changes, such as a pending task, is named by `nextObservation`: a fresh key for
 *   each look, so treg cannot answer it from an earlier look's stored answer, and the same key for a retry.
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
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';

const { tregCalls, settings } = schema;

const BASE = 'https://treg.to/call/';
const ACTOR = systemActor('treg');
export const TREG_CAP_SETTING = 'growth.treg_cap_usd';
/** treg waits up to 180 seconds for a provider, and a client that leaves early still pays for the call. */
const TIMEOUT_MS = 200_000;

/** treg or the provider behind it failed in a way that is known; the call may be tried again with the same key. */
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
  /** The week the job runs for. */
  runOn: string;
  /** Tells this call from the job's others, and is the same when the call is tried again. */
  request: string;
  /** What is called, for the record; never a person's words. */
  tool: string;
  /** The path after `https://treg.to/call/`. */
  path: string;
  body?: unknown;
  /** The most this call may cost, in US dollars: sent as the route ceiling, reserved, and counted against the cap. */
  maxCostUsd: number;
  /** When the call is made; the month's cap counts by it. The caller's clock when not given. */
  now?: Date;
  assertCurrent?: (scope: BusinessScope) => Promise<void>;
}

export type TregResult =
  | { kind: 'ok'; json: unknown; chargeMicro: number; callId: string | null }
  | { kind: 'stopped'; reason: 'cap' | 'refused' | 'uncertain' };

export interface TregCaller {
  call(db: Database, business: { businessId: string }, request: TregRequest): Promise<TregResult>;
}

/** The caller, or null when the token is not set: treg is then off. */
export function tregFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch = fetch,
  clock: () => Date = () => new Date(),
): TregCaller | null {
  const token = env.TREG_KEY?.trim();
  if (!token) return null;
  return { call: (db, business, request) => callTreg(token, fetchImpl, clock, db, business, request) };
}

/**
 * The refusal an answer names, or null when it is not one a retry cannot mend. Only a JSON body treg wrote
 * counts: a 401, 402, 403 or 429 from a gateway in front of it has none and is a failure to try again.
 */
function refusalOf(status: number, body: unknown): TregRefusal | null {
  if (body === null || typeof body !== 'object') return null;
  const named = (body as { error?: unknown }).error;
  if (status === 401) return 'unauthorized';
  const refusal = TREG_REFUSALS.find((name) => name === named);
  if (!refusal) return null;
  if (status === 402 && (refusal === 'insufficient_balance' || refusal === 'route_max_cost')) return refusal;
  if (status === 403 && refusal === 'funds_required') return refusal;
  if (status === 429 && refusal === 'member_spend_cap_reached') return refusal;
  return null;
}

const monthBounds = (at: Date) => ({
  from: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)),
  to: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)),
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

/**
 * What the month `at` falls in has cost so far, in millionths of a dollar: the charge of every row made in
 * it, reserved and held ones at their ceiling. `job` narrows it to one job; `exceptRunOn` leaves out one week of it,
 * which a retried run of that week is about to spend again.
 */
export async function tregMonthSpentMicro(
  scope: BusinessScope,
  at: Date,
  only: { job?: string; exceptRunOn?: string } = {},
): Promise<number> {
  const { from, to } = monthBounds(at);
  const [spent] = await scope.tx
    .select({ micro: sql<number>`coalesce(sum(${tregCalls.chargeMicro}), 0)::bigint` })
    .from(tregCalls)
    .where(
      and(
        eq(tregCalls.businessId, scope.businessId),
        gte(tregCalls.createdAt, from),
        lt(tregCalls.createdAt, to),
        only.job ? eq(tregCalls.job, only.job) : undefined,
        only.exceptRunOn ? ne(tregCalls.runOn, only.exceptRunOn) : undefined,
      ),
    );
  return Number(spent?.micro ?? 0);
}

const lockBusiness = (scope: BusinessScope) =>
  scope.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`treg:${scope.businessId}`}, 0))`);

/** Connection failures that happen before a byte is sent: the only ones a paid call may be tried again after. */
const NEVER_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);
function neverSent(error: unknown): boolean {
  const { code, cause } = (error ?? {}) as { code?: unknown; cause?: { code?: unknown } };
  return [code, cause?.code].some((c) => typeof c === 'string' && NEVER_SENT.has(c));
}

async function event(
  scope: BusinessScope,
  row: { id: string; tool: string },
  outcome: TregOutcome,
  chargeMicro: number,
  now: Date,
) {
  await appendEvent(scope, {
    type: 'treg.call',
    actor: ACTOR,
    subjectId: row.id,
    payload: { tool: row.tool, outcome, chargeMicro },
    idempotencyKey: `treg.call:${row.id}:${outcome}:${chargeMicro}`,
    occurredAt: now,
  });
}

/**
 * Whether calls of this job and week had been answered before a stop, and whether the same stop was already
 * shown since treg last answered: that one is not told again. A stop not yet shown is told with the first.
 */
async function stopFacts(
  scope: BusinessScope,
  request: TregRequest,
  outcome: 'capped' | 'refused' | 'held',
  refusal: TregRefusal | null,
) {
  const [answered] = await scope.tx
    .select({ id: tregCalls.id })
    .from(tregCalls)
    .where(
      and(
        eq(tregCalls.businessId, scope.businessId),
        eq(tregCalls.job, request.job),
        eq(tregCalls.runOn, request.runOn),
        eq(tregCalls.outcome, 'ok'),
      ),
    )
    .limit(1);
  const [lastOk] = await scope.tx
    .select({ at: tregCalls.createdAt })
    .from(tregCalls)
    .where(and(eq(tregCalls.businessId, scope.businessId), eq(tregCalls.outcome, 'ok')))
    .orderBy(desc(tregCalls.createdAt))
    .limit(1);
  const [told] = await scope.tx
    .select({ id: tregCalls.id })
    .from(tregCalls)
    .where(
      and(
        eq(tregCalls.businessId, scope.businessId),
        eq(tregCalls.outcome, outcome),
        refusal ? eq(tregCalls.refusal, refusal) : isNull(tregCalls.refusal),
        isNotNull(tregCalls.shownAt),
        lastOk ? gte(tregCalls.createdAt, lastOk.at) : undefined,
      ),
    )
    .limit(1);
  return { partial: answered !== undefined, told: told !== undefined };
}

type Held = typeof tregCalls.$inferSelect;

async function callTreg(
  token: string,
  fetchImpl: typeof fetch,
  clock: () => Date,
  db: Database,
  business: { businessId: string },
  request: TregRequest,
): Promise<TregResult> {
  const key = `${request.job}:${request.runOn}:${request.request}`;
  const ceilingMicro = Math.ceil(request.maxCostUsd * 1_000_000);
  const now = request.now ?? clock();

  /** Moves a row to `held` at its ceiling, with the facts the panel tells it by. */
  const hold = async (scope: BusinessScope, row: Held) => {
    const facts = await stopFacts(scope, request, 'held', null);
    const [held] = await scope.tx
      .update(tregCalls)
      .set({ outcome: 'held', partial: facts.partial, shownAt: facts.told ? now : null })
      .where(and(eq(tregCalls.businessId, scope.businessId), eq(tregCalls.id, row.id)))
      .returning();
    await event(scope, held!, 'held', held!.chargeMicro, now);
  };

  const gate = await withBusiness(db, business, async (scope) => {
    await lockBusiness(scope);
    const rowsOfWeek = await scope.tx
      .select()
      .from(tregCalls)
      .where(
        and(
          eq(tregCalls.businessId, scope.businessId),
          eq(tregCalls.job, request.job),
          eq(tregCalls.runOn, request.runOn),
          inArray(tregCalls.outcome, ['reserved', 'held', 'capped', 'refused']),
        ),
      );
    // A call of this week that was reserved and never settled was sent, or may have been: it is unread, like a
    // lost answer, and the week stops on it.
    for (const row of rowsOfWeek) if (row.outcome === 'reserved') await hold(scope, row);
    if (rowsOfWeek.some((r) => r.outcome === 'reserved' || r.outcome === 'held'))
      return { stop: 'uncertain' as const };
    if (rowsOfWeek.some((r) => r.outcome === 'refused')) return { stop: 'refused' as const };
    if (rowsOfWeek.some((r) => r.outcome === 'capped')) return { stop: 'cap' as const };
    const capMicro = Math.round((await tregCapUsd(scope)) * 1_000_000);
    const spent = await tregMonthSpentMicro(scope, now);
    await request.assertCurrent?.(scope);
    if (spent + ceilingMicro > capMicro) {
      const facts = await stopFacts(scope, request, 'capped', null);
      const [capped] = await scope.tx
        .insert(tregCalls)
        .values({
          businessId: scope.businessId,
          job: request.job,
          runOn: request.runOn,
          tool: request.tool,
          idempotencyKey: key,
          outcome: 'capped',
          partial: facts.partial,
          shownAt: facts.told ? now : null,
          createdAt: now,
        })
        .returning();
      await event(scope, capped!, 'capped', 0, now);
      return { stop: 'cap' as const };
    }
    const [row] = await scope.tx
      .insert(tregCalls)
      .values({
        businessId: scope.businessId,
        job: request.job,
        runOn: request.runOn,
        tool: request.tool,
        idempotencyKey: key,
        outcome: 'reserved',
        chargeMicro: ceilingMicro,
        createdAt: now,
      })
      .returning();
    await event(scope, row!, 'reserved', ceilingMicro, now);
    return { row: row! };
  });
  if ('stop' in gate) return { kind: 'stopped', reason: gate.stop };
  const reserved = gate.row;

  /** Settles the row: its state, and what it now holds of the month's spend (a held call keeps its ceiling). */
  const settle = (
    outcome: 'ok' | 'refused' | 'failed' | 'held',
    change: { chargeMicro?: number; callId?: string | null; status?: number; refusal?: TregRefusal },
  ) =>
    withBusiness(db, business, async (scope) => {
      await lockBusiness(scope);
      await request.assertCurrent?.(scope);
      const facts =
        outcome === 'refused' || outcome === 'held'
          ? await stopFacts(scope, request, outcome, change.refusal ?? null)
          : null;
      const chargeMicro = outcome === 'held' ? reserved.chargeMicro : (change.chargeMicro ?? 0);
      const [row] = await scope.tx
        .update(tregCalls)
        .set({
          outcome,
          chargeMicro,
          status: change.status ?? null,
          callId: change.callId ?? null,
          ...(change.refusal ? { refusal: change.refusal } : {}),
          ...(facts ? { partial: facts.partial, shownAt: facts.told ? now : null } : {}),
        })
        .where(and(eq(tregCalls.businessId, scope.businessId), eq(tregCalls.id, reserved.id)))
        .returning();
      await event(scope, row!, outcome, chargeMicro, now);
    });
  /** The answer was not read, so the call may have been billed: it keeps its ceiling and is not sent again. */
  const unread = async (change: { callId?: string | null; status?: number } = {}): Promise<TregResult> => {
    await settle('held', change);
    return { kind: 'stopped', reason: 'uncertain' };
  };

  let response: Response;
  try {
    response = await fetchImpl(`${BASE}${request.path}`, {
      method: request.body === undefined ? 'GET' : 'POST',
      // The token is a header of ours, which a followed redirect would carry to another host.
      redirect: 'manual',
      headers: {
        'x-treg-token': token,
        'idempotency-key': key,
        'x-treg-route-max-cost': String(request.maxCostUsd),
        ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    if (neverSent(error)) {
      await settle('failed', { chargeMicro: 0 });
      throw new TregProviderError(null, request.tool);
    }
    return unread();
  }
  const header = (name: string) => {
    const value = response.headers.get(name);
    return value === null || value.trim() === '' || !Number.isFinite(Number(value))
      ? null
      : Math.max(0, Math.trunc(Number(value)));
  };
  const status = response.status;
  const callId = response.headers.get('x-treg-call-id');
  const billed = header('x-treg-cost-micro');
  // treg's own answers carry its call id or its charge; a gateway's do not, and a paid call behind one is unread.
  const fromTreg = callId !== null || billed !== null;

  if (status >= 300 && status < 400) {
    await settle('failed', { chargeMicro: billed ?? 0, callId, status });
    throw new Error(`treg answered ${request.tool} with a redirect (${status}), which is not followed`);
  }

  let body: unknown;
  try {
    const text = await response.text();
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
  } catch {
    return unread({ callId, status });
  }

  if (response.ok) {
    if (body === undefined) return unread({ callId, status });
    const chargeMicro = billed ?? ceilingMicro;
    await settle('ok', { chargeMicro, callId, status });
    return { kind: 'ok', json: body, chargeMicro, callId };
  }
  const refusal = refusalOf(status, body);
  if (refusal) {
    await settle('refused', { chargeMicro: 0, status, refusal });
    return { kind: 'stopped', reason: 'refused' };
  }
  if (!fromTreg || body === undefined) return unread({ callId, status });
  await settle('failed', { chargeMicro: billed ?? 0, callId, status });
  if (status === 424 || status === 429 || status >= 500) throw new TregProviderError(status, request.tool);
  throw new Error(`treg refused ${request.tool} (${status}) for a reason no retry mends`);
}

/**
 * The name of the next look at something that changes, such as a task still pending: `name` and the number of
 * looks already made that treg answered or may have answered. A look that failed before it was sent does not
 * count, so its retry carries the same key, and a look after an answered one carries a new key, which treg
 * cannot answer from the earlier one's stored answer.
 */
export async function nextObservation(
  db: Database,
  business: { businessId: string },
  job: string,
  runOn: string,
  name: string,
): Promise<string> {
  const prefix = `${job}:${runOn}:${name}:`;
  const [made] = await withBusiness(db, business, (scope) =>
    scope.tx
      .select({ n: sql<number>`count(*)::int` })
      .from(tregCalls)
      .where(
        and(
          eq(tregCalls.businessId, scope.businessId),
          sql`starts_with(${tregCalls.idempotencyKey}, ${prefix})`,
          ne(tregCalls.outcome, 'failed'),
          ne(tregCalls.outcome, 'capped'),
        ),
      ),
  );
  return `${name}:${(made?.n ?? 0) + 1}`;
}

/**
 * The stops treg calls ran into that the founder has not been shown: a cap, each refusal, and a call whose
 * answer was lost, each once however many records it has. Nothing is marked: the panel says, in
 * `markTregStopsShown`, that it has drawn them. A stop is left out when treg has answered a call since, as the
 * trouble is over.
 */
export async function tregStopsToShow(scope: BusinessScope): Promise<TregStop[]> {
  const [lastOk] = await scope.tx
    .select({ at: tregCalls.createdAt })
    .from(tregCalls)
    .where(and(eq(tregCalls.businessId, scope.businessId), eq(tregCalls.outcome, 'ok')))
    .orderBy(desc(tregCalls.createdAt))
    .limit(1);
  const rows = await scope.tx
    .select({
      id: tregCalls.id,
      at: tregCalls.createdAt,
      outcome: tregCalls.outcome,
      refusal: tregCalls.refusal,
      partial: tregCalls.partial,
    })
    .from(tregCalls)
    .where(
      and(
        eq(tregCalls.businessId, scope.businessId),
        inArray(tregCalls.outcome, ['capped', 'refused', 'held']),
        isNull(tregCalls.shownAt),
        lastOk ? gte(tregCalls.createdAt, lastOk.at) : undefined,
      ),
    )
    .orderBy(tregCalls.createdAt, tregCalls.id);
  const kinds = new Map<string, TregStop>();
  for (const row of rows) {
    const kind = `${row.outcome}:${row.refusal ?? ''}`;
    const told = kinds.get(kind);
    kinds.set(kind, {
      at: row.at.toISOString(),
      reason: row.outcome === 'capped' ? 'cap' : row.outcome === 'held' ? 'uncertain' : 'refused',
      refusal: row.refusal,
      partial: row.partial || (told?.partial ?? false),
      ids: [...(told?.ids ?? []), row.id],
    });
  }
  return [...kinds.values()];
}

/** Marks stops shown once the panel says it drew them. Returns how many were newly marked. */
export async function markTregStopsShown(
  scope: BusinessScope,
  ids: string[],
  by: Parameters<typeof appendEvent>[1]['actor'],
  now: Date,
): Promise<number> {
  const rows = await scope.tx
    .update(tregCalls)
    .set({ shownAt: now })
    .where(
      and(
        eq(tregCalls.businessId, scope.businessId),
        inArray(tregCalls.id, ids),
        inArray(tregCalls.outcome, ['capped', 'refused', 'held']),
        isNull(tregCalls.shownAt),
      ),
    )
    .returning({ id: tregCalls.id, refusal: tregCalls.refusal });
  for (const row of rows)
    await appendEvent(scope, {
      type: 'treg.stop_shown',
      actor: by,
      subjectId: row.id,
      payload: { refusal: row.refusal },
      idempotencyKey: `treg.stop_shown:${row.id}`,
      occurredAt: now,
    });
  return rows.length;
}
