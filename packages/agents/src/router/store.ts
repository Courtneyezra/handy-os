/** Step 5: the route kept on the conversation, and the readings of a kept route the desk and the sales list share. */
import {
  NO_BELTS,
  recordRoute,
  setIntent,
  type CaseFile,
  type CaseFileDeps,
  type RouteRecord,
  type Turn,
} from '@handy-os/desk';
import type { Route } from './types';

/**
 * A sales turn's stored route (the catalogue's "Not a customer: sales"; `§who` "Not a customer": "A
 * router outcome, not a lane: no specialist, no composer"; answer 149): intent `sales` and no lane.
 * The one reading api/sales-calls.ts makes to put a messaging file on the sales list beside the
 * sales calls, so the desk and the list agree on what a sales turn is.
 */
export function isSalesRoute(r: Pick<RouteRecord, 'intent' | 'lanes'> | null | undefined): boolean {
  return !!r && r.intent === 'sales' && r.lanes.length === 0;
}

/**
 * An inbound WhatsApp or SMS message (answer 149, "Sales pitches on WhatsApp or SMS") whose stored
 * route, its own or that of the burst it was read in (`RouteRecord.messages`), is a sales turn's. A call's reading is the call classifier's; an email or a web form the
 * router reads as sales is not one of these, and the desk holds it on Ben's card instead.
 */
export function isSalesMessageTurn(file: CaseFile, turn: Turn): boolean {
  if (turn.direction !== 'inbound' || turn.kind === 'call_transcript') return false;
  if (turn.channel !== 'whatsapp' && turn.channel !== 'sms') return false;
  return isSalesRoute(file.routes?.find((r) => r.turnId === turn.id || !!r.messages?.includes(turn.id)));
}

/**
 * Every inbound turn on the file is a sales message (`isSalesMessageTurn`), with no call of any
 * kind: the desk cannot read a call's verdict, so only such a file is left unheld for the sales
 * list. Any other file carrying a pitch has it held on Ben's card (desk.ts).
 */
export function onlySalesMessages(file: CaseFile): boolean {
  return file.turns.every((t) => t.direction !== 'inbound' || isSalesMessageTurn(file, t));
}

/** A route for the desk's own background step, with no customer turn read: Quoting's alone (desk.ts recoverDraft). */
export function quotingOnlyRoute(file: CaseFile): Route {
  return {
    continuity: 'continue',
    intent: file.intent ?? null,
    asks: [],
    subjects: ['quoting'],
    held: [],
    proposedStage: file.stage,
    party: 'customer',
    turnKind: 'other',
    exceptions: [],
    belts: { ...NO_BELTS },
    nets: [],
    moneyToQuoting: false,
    sendNothing: false,
    companyName: null,
    fallback: false,
    fallbackNamed: [],
    error: null,
    call: {
      role: 'router',
      model: 'none',
      effort: null,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costPence: 0,
      durationMs: 0,
    },
  };
}

/**
 * Step 5: the route is kept on the conversation, and the conversation's intent changes here and
 * only here, with the turn that caused it (Contract 2). "Not ready yet, or more to follow" leaves
 * the conversation's intent where it was, as its current lane does, and so does a turn on which R12
 * kept the job lane: the job is still being scoped, so the customer's next turn answering it still
 * reaches Scoping. The stored route's `intent` is still the reading's.
 */
export function keepRoute(file: CaseFile, turn: Turn, r: Route, deps: CaseFileDeps = {}): RouteRecord | null {
  const jobKept = r.unnamed?.what === 'kept';
  if (r.intent && !r.sendNothing && !jobKept && r.intent !== 'not_ready_or_more' && r.intent !== file.intent)
    setIntent(file, r.intent, turn.id, deps);
  const kept = recordRoute(
    file,
    {
      turnId: turn.id,
      ...(turn.burst && turn.burst.length > 1 ? { messages: [...turn.burst] } : {}),
      intent: r.intent,
      continuity: r.continuity,
      party: r.party,
      lanes: [...r.subjects],
      held: r.held.map((h) => ({ ...h })),
      // The reading itself, so the record says whether one lane came of one subject or of two
      // sharing a lane, and a single label over a mixed turn is findable in the record (R12).
      ...(r.asks.length ? { asks: r.asks.map((a) => a.intent) } : {}),
      ...(r.asks.some((a) => a.priceNegotiation) ? { priceNegotiation: true as const } : {}),
      ...(r.unnamed ? { unnamed: { ...r.unnamed } } : {}),
      exceptions: [...r.exceptions],
      nets: [...r.nets],
      reason: r.error ? `router error: ${r.error}` : `turn ${r.turnKind}`,
      // The names the failed reading carried go on the record, never the text they came from: what the
      // hint was is readable afterwards without the output's words being kept anywhere (`fallbackNamed`).
      ...(r.fallback
        ? {
            fallback: {
              error: r.error ?? 'no reading',
              failed: null,
              pagedAt: null,
              ...(r.fallbackNamed.length ? { named: [...r.fallbackNamed] } : {}),
            },
          }
        : {}),
    },
    deps,
  );
  return kept.ok ? kept.value : null;
}
