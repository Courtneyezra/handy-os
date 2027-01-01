/**
 * The one caller of treg (treg.to), the pay-per-call tool service (HAO-2130, part treg-caller). Every call
 * the worker makes to treg goes through `TregCaller.call`: it sends the team's agent token, an
 * `Idempotency-Key` built from job, week and request, and `X-Treg-Route-Max-Cost`, and keeps one row of
 * `treg_calls` with an event in the same transaction as each change of it: the tool, treg's own charge
 * (`X-Treg-Cost-Micro`), its call id (`X-Treg-Call-Id`) and what came of it. treg is in early access with no
 * uptime promise.
 *
 * - Spend is reserved before a call is sent. Under a lock on the business, the month's charges (every row
 *   made this month, a call in flight or with a lost answer at its ceiling) plus the call's own ceiling must
 *   fit under `growth.treg_cap_usd`, else the call is not sent, is kept as `capped` and comes back
 *   `stopped`; otherwise its row is written `reserved` at the ceiling in the same transaction, so a second
 *   call cannot spend the same room. The answer replaces the ceiling with treg's own figure.
 * - A replay (same key inside treg's 24 hours) is billed `0` with the first call's charge in
 *   `X-Treg-Original-Cost-Micro`; that original bill is what the row then holds, and it stays in the month
 *   the row was made in, so a call sent in one month and replayed in the next counts in the first.
 * - A refusal treg gives that a retry cannot mend (401; 402 `insufficient_balance` or `route_max_cost`; 403
 *   `funds_required`; 429 `member_spend_cap_reached`), read only from a JSON body treg wrote, is kept and
 *   comes back `stopped`, never retried: a later call for the same job and week is not sent either, as
 *   Google's refusal is kept in `search-console.ts`. The same status with no JSON body is a gateway's, not
 *   treg's, and is treated as a provider failure.
 * - A failure on treg's or the provider's side (424, any other 429, 5xx, a gateway's answer, a dropped,
 *   timed-out or half-read call) throws `TregProviderError`, so the queue tries again; the retry sends the
 *   same key, which treg answers from its stored answer without charging again. A call whose answer was lost
 *   stays `reserved` (it may have been billed) until a retry reads the original bill.
 * - A redirect is never followed: the token would go with it. It is kept as a failure.
 * - A call sent with `idempotent: false` (a poll of a result that may still be pending) carries no key, so
 *   treg cannot answer it from a stored "pending".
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
import { randomUUID } from 'node:crypto';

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
  /** False sends no `Idempotency-Key`, for a read whose answer must be fresh each time; `request` then only names the row. */
  idempotent?: boolean;
  /** When the call is made; the month's cap counts by it. The caller's clock when not given. */
  now?: Date;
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
 * it, reserved ones at their ceiling. `job` narrows it to one job; `exceptRunOn` leaves out one week of it,
 * which a retried run of that week is about to spend again.
 */
export async function tregMonthSpentMicro(
  scope: BusinessScope,
  at: Date,
  only: { job?: string; exceptRunOn?: string; exceptKey?: string } = {},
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
        only.exceptKey ? ne(tregCalls.idempotencyKey, only.exceptKey) : undefined,
      ),
    );
  return Number(spent?.micro ?? 0);
}

const lockBusiness = (scope: BusinessScope) =>
  scope.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`treg:${scope.businessId}`}, 0))`);

/** The call's row, if it was ever made: one row follows a key through its states. */
async function rowOf(scope: BusinessScope, key: string) {
  const [row] = await scope.tx
    .select()
    .from(tregCalls)
    .where(
      and(
        eq(tregCalls.businessId, scope.businessId),
        eq(tregCalls.idempotencyKey, key),
        ne(tregCalls.outcome, 'capped'),
      ),
    );
  return row ?? null;
}

async function event(
  scope: BusinessScope,
  row: { id: string; tool: string; attempts: number },
  key: string,
  outcome: TregOutcome,
  chargeMicro: number,
  now: Date,
  /** Tells a second change of the same state in one attempt from the first, such as a lost answer read again. */
  detail = '',
) {
  await appendEvent(scope, {
    type: 'treg.call',
    actor: ACTOR,
    subjectId: row.id,
    payload: { tool: row.tool, outcome, chargeMicro },
    idempotencyKey: `treg.call:${key}:${row.attempts}:${outcome}${detail}`,
    occurredAt: now,
  });
}

/**
 * Whether calls of this job and week had been sent before a stop, and whether the stop repeats one not yet
 * over: the same stop already on the record since treg last answered is told with the first, not again.
 */
async function stopFacts(
  scope: BusinessScope,
  request: TregRequest,
  outcome: 'capped' | 'refused',
  refusal: TregRefusal | null,
) {
  const [sent] = await scope.tx
    .select({ id: tregCalls.id })
    .from(tregCalls)
    .where(
      and(
        eq(tregCalls.businessId, scope.businessId),
        eq(tregCalls.job, request.job),
        eq(tregCalls.runOn, request.runOn),
        inArray(tregCalls.outcome, ['reserved', 'ok']),
      ),
    )
    .limit(1);
  const [lastOk] = await scope.tx
    .select({ at: tregCalls.createdAt })
    .from(tregCalls)
    .where(and(eq(tregCalls.businessId, scope.businessId), eq(tregCalls.outcome, 'ok')))
    .orderBy(desc(tregCalls.createdAt))
    .limit(1);
  const [same] = await scope.tx
    .select({ id: tregCalls.id })
    .from(tregCalls)
    .where(
      and(
        eq(tregCalls.businessId, scope.businessId),
        eq(tregCalls.outcome, outcome),
        refusal ? eq(tregCalls.refusal, refusal) : isNull(tregCalls.refusal),
        lastOk ? gte(tregCalls.createdAt, lastOk.at) : undefined,
      ),
    )
    .limit(1);
  return { partial: sent !== undefined, repeats: same !== undefined };
}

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
  const idempotent = request.idempotent !== false;

  const gate = await withBusiness(db, business, async (scope) => {
    await lockBusiness(scope);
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
    if (stopped) return { stop: stopped.outcome === 'capped' ? ('cap' as const) : ('refused' as const) };
    const earlier = await rowOf(scope, key);
    // A call already reserved or answered has its spend counted: sending it again, as the queue's retry
    // does, asks treg to replay it, which bills nothing new.
    if (earlier && (earlier.outcome === 'reserved' || earlier.outcome === 'ok')) return { row: earlier };
    const capMicro = Math.round((await tregCapUsd(scope)) * 1_000_000);
    const spent = await tregMonthSpentMicro(scope, now, earlier ? { exceptKey: key } : {});
    if (spent + ceilingMicro > capMicro) {
      await request.assertCurrent?.(scope);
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
          shownAt: facts.repeats ? now : null,
          createdAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: tregCalls.id, tool: tregCalls.tool, attempts: tregCalls.attempts });
      if (capped) await event(scope, capped, key, 'capped', 0, now);
      return { stop: 'cap' as const };
    }
    await request.assertCurrent?.(scope);
    if (earlier) {
      // A billed failure keeps the month it was made in; an unbilled one moves to today's.
      const [row] = await scope.tx
        .update(tregCalls)
        .set({
          outcome: 'reserved',
          chargeMicro: ceilingMicro + earlier.chargeMicro,
          attempts: earlier.attempts + 1,
          ...(earlier.chargeMicro === 0 ? { createdAt: now } : {}),
        })
        .where(and(eq(tregCalls.businessId, scope.businessId), eq(tregCalls.id, earlier.id)))
        .returning();
      await event(scope, row!, key, 'reserved', row!.chargeMicro, now);
      return { row: row! };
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
    await event(scope, row!, key, 'reserved', ceilingMicro, now);
    return { row: row! };
  });
  if ('stop' in gate) return { kind: 'stopped', reason: gate.stop };
  const held = gate.row;

  /** Settles the row: its state, and what it now holds of the month's spend. */
  const settle = (
    outcome: 'ok' | 'refused' | 'failed' | 'reserved',
    change: { chargeMicro: number; callId?: string | null; status?: number; refusal?: TregRefusal },
  ) =>
    withBusiness(db, business, async (scope) => {
      await lockBusiness(scope);
      await request.assertCurrent?.(scope);
      const facts =
        outcome === 'refused' ? await stopFacts(scope, request, 'refused', change.refusal ?? null) : null;
      const [row] = await scope.tx
        .update(tregCalls)
        .set({
          outcome,
          chargeMicro: change.chargeMicro,
          status: change.status ?? null,
          callId: change.callId ?? held.callId,
          ...(change.refusal ? { refusal: change.refusal } : {}),
          ...(facts ? { partial: facts.partial, shownAt: facts.repeats ? now : null } : {}),
        })
        .where(and(eq(tregCalls.businessId, scope.businessId), eq(tregCalls.id, held.id)))
        .returning();
      await event(
        scope,
        row!,
        key,
        outcome,
        change.chargeMicro,
        now,
        `:${change.chargeMicro}:${change.status ?? ''}`,
      );
    });

  let response: Response;
  try {
    response = await fetchImpl(`${BASE}${request.path}`, {
      method: request.body === undefined ? 'GET' : 'POST',
      // The token is a header of ours, which a followed redirect would carry to another host.
      redirect: 'manual',
      headers: {
        'x-treg-token': token,
        ...(idempotent ? { 'idempotency-key': key } : {}),
        'x-treg-route-max-cost': String(request.maxCostUsd),
        ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // It may have been billed: the row stays reserved at its ceiling until a retry reads the original bill.
    throw new TregProviderError(null, request.tool);
  }
  const header = (name: string) => {
    const value = response.headers.get(name);
    return value === null || value.trim() === '' || !Number.isFinite(Number(value))
      ? null
      : Math.max(0, Math.trunc(Number(value)));
  };
  const status = response.status;
  const callId = response.headers.get('x-treg-call-id');
  const replayed = response.headers.get('x-treg-idempotent-replay') === 'true';
  // On a replay the bill is the first call's, which this row either holds at its ceiling or never saw.
  const billed = replayed
    ? (header('x-treg-original-cost-micro') ?? held.chargeMicro)
    : header('x-treg-cost-micro');
  // An ok row that is sent again without a key is a new bill on top of the first.
  const earlierBill = held.outcome === 'ok' && !replayed ? held.chargeMicro : 0;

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
    // Headers came and the body did not: the call may be billed, and a retry will replay it.
    await settle('reserved', { chargeMicro: billed ?? held.chargeMicro, callId, status });
    throw new TregProviderError(status, request.tool);
  }

  if (response.ok) {
    if (body === undefined) {
      await settle('reserved', { chargeMicro: billed ?? held.chargeMicro, callId, status });
      throw new TregProviderError(status, request.tool);
    }
    const chargeMicro = (billed ?? 0) + earlierBill;
    await settle('ok', { chargeMicro, callId, status });
    return { kind: 'ok', json: body, chargeMicro, callId };
  }
  const refusal = refusalOf(status, body);
  if (refusal) {
    await settle('refused', { chargeMicro: 0, status, refusal });
    return { kind: 'stopped', reason: 'refused' };
  }
  // A billed failure keeps its charge in the month's figure; treg replays it free on a retry.
  await settle('failed', { chargeMicro: billed ?? 0, callId, status });
  if (status === 424 || status === 429 || status >= 500 || body === undefined)
    throw new TregProviderError(status, request.tool);
  throw new Error(`treg refused ${request.tool} (${status}) for a reason no retry mends`);
}

/** A unique name for a read that is never repeated under a key, so each poll is its own row. */
export const freshRequest = (name: string) => `${name}:${randomUUID()}`;

/**
 * Each distinct stop treg calls ran into that the founder has not been told, once: a cap, and each refusal
 * on its own. They are marked told in the same transaction, so a second look finds nothing. A stop is left
 * out when treg has answered a call since, as the trouble is over.
 */
export async function takeTregStop(
  scope: BusinessScope,
  by: Parameters<typeof appendEvent>[1]['actor'],
  now: Date,
): Promise<TregStop[]> {
  const [lastOk] = await scope.tx
    .select({ at: tregCalls.createdAt })
    .from(tregCalls)
    .where(and(eq(tregCalls.businessId, scope.businessId), eq(tregCalls.outcome, 'ok')))
    .orderBy(desc(tregCalls.createdAt))
    .limit(1);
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
      partial: tregCalls.partial,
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
  const kinds = new Map<string, TregStop>();
  for (const row of [...rows].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    if (lastOk && row.at.getTime() < lastOk.at.getTime()) continue;
    const kind = `${row.outcome}:${row.refusal ?? ''}`;
    const told = kinds.get(kind);
    kinds.set(kind, {
      at: row.at.toISOString(),
      reason: row.outcome === 'capped' ? 'cap' : 'refused',
      refusal: row.refusal,
      partial: row.partial || (told?.partial ?? false),
    });
  }
  return [...kinds.values()];
}
