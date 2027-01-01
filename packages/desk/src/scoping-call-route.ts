/**
 * The scoping skill's staff-call route (HAO-1988 part scoping-staff-call; rules C1 to C4, C8, C13,
 * HAO-671 and HAO-1416). Scoping takes the call route for a case on one of three triggers, each
 * already a commitment the desk makes today, and only once a case:
 *
 *   explicit_request      the customer asked to be rung (ruling 270)
 *   accepted_offer        the customer said yes to the call the desk offered
 *   callback_commitment   a callback is owed and nobody has spoken to them since (`callbackOwedAt`)
 *
 * Taking the route does not ring, book, hold or hand the case to Ben: ringing stays with the call
 * bridge and the owed-callback list, a text-only customer is never routed, and an offer nobody has
 * accepted is not a trigger, so scoping and quoting carry on while one stands. It records the one
 * gap the quote gate still names, so the person who rings is told the one thing left to learn beside
 * the chat the call card already shows. What the call learns arrives as a transcript turn whose facts
 * feed the same scope revision, so the same gate reads them (`quoteReadiness`).
 */
import type { CaseFile, Party, Turn } from './case-file';
import { callbackOwedAt } from './call-situation';
import { quoteReadiness } from './quote-readiness';

export const SCOPING_CALL_TRIGGERS = ['explicit_request', 'accepted_offer', 'callback_commitment'] as const;
export type ScopingCallTrigger = (typeof SCOPING_CALL_TRIGGERS)[number];

/** What was recorded when the case took the route: kept on the case, so a second look finds it. */
export interface ScopingCallRecord {
  trigger: ScopingCallTrigger;
  at: string;
  turnId: string;
  /** The one gap the quote gate named at that moment for the person ringing; null when the case could already quote. */
  gap: { key: string; detail: string } | null;
}

export type ScopingCallDecision =
  | { route: 'call'; record: ScopingCallRecord }
  | { route: 'chat'; why: 'already_routed' | 'text_only' | 'not_a_text_channel' | 'no_trigger' };

/** What this turn did: the customer's own words or answer, as the desk has read them already. */
export interface ScopingCallSignals {
  explicitRequest: boolean;
  acceptedOffer: boolean;
}

/**
 * Whether scoping takes the call route on this turn. Pure: the caller stores `record` on the case
 * (`file.scopingCall`), which is what makes a second call for the same case answer `already_routed`.
 */
export function scopingCallRoute(
  file: CaseFile,
  party: Party,
  turn: Turn,
  signals: ScopingCallSignals,
  at: Date,
): ScopingCallDecision {
  if (file.scopingCall) return { route: 'chat', why: 'already_routed' };
  if (party.prefersText || party.role === 'internal') return { route: 'chat', why: 'text_only' };
  if (turn.channel !== 'whatsapp' && turn.channel !== 'sms')
    return { route: 'chat', why: 'not_a_text_channel' };
  const trigger: ScopingCallTrigger | null = signals.explicitRequest
    ? 'explicit_request'
    : signals.acceptedOffer
      ? 'accepted_offer'
      : callbackOwedAt(file)
        ? 'callback_commitment'
        : null;
  if (!trigger) return { route: 'chat', why: 'no_trigger' };
  const readiness = quoteReadiness(file);
  return {
    route: 'call',
    record: {
      trigger,
      at: at.toISOString(),
      turnId: turn.id,
      gap: readiness.verdict === 'refuse' ? { key: readiness.gap.key, detail: readiness.gap.detail } : null,
    },
  };
}
