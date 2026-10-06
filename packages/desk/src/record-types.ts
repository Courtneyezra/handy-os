/**
 * Small record types the conversation record carries that belong to parts of the system built
 * elsewhere: which road a model call took, a tool call's record, a quote's states, and the keys of
 * a call's record. Each is the definition handyservices-app held beside its own lane
 * (`models/shape.ts`, `mcp/connection.ts`, `quoting/quote-record.ts`, `shared/ben-call-record.ts`).
 */

/**
 * Which road a call took. `direct` is the provider that served it before the gateway landed;
 * `gateway` is the model gateway (answer 193), the layer's default route once its switch is on; and
 * `standby` is the direct Anthropic key the layer falls back to, silently, when the gateway cannot
 * be reached on one of the three calls inside a customer's turn (answer 198). The call site never
 * chooses: the layer does, and the record says which it was.
 */
export type ModelRoute = 'direct' | 'gateway' | 'standby';

export interface ToolCallRecord {
  /** The server that answered, or null when no connected server carries the tool. */
  server: string | null;
  tool: string;
  outcome: 'answered' | 'refused';
  reason?: string;
}

/**
 * What one issue did to the price. `uplift` is the one reissue at five per cent over what the
 * customer first saw (answer 153); `held` is that same one reissue at the original price, because
 * our own delay caused the lapse (answer 141); `renewal` is the one renewal after it, at the price
 * the reissue set, with no further increase (answer 180). Absent on a record written before the
 * kinds existed, which is read as an uplift.
 */
export type ReissueKind = 'uplift' | 'held' | 'renewal';

/**
 * The states a chase is answered from (the page's `§mcp` Quoting row, "Quote status: live, lapsed,
 * sent, opened", and `§escalation` "Chasing a quote": "Quote status: sent, opened, with Ben").
 * Each is the row's own reading, never a guess: `with_ben` while the quote is still a draft Ben has
 * not priced and sent, `sent` once it has gone and nobody has opened it, `opened` once the quote
 * page recorded the customer opening it, `lapsed` once its price lock has passed, `accepted` once
 * the deposit is paid. `revoked` and `superseded` are the row's own statuses and nothing about them
 * is read back to a customer.
 */
export type QuoteChaseState =
  'with_ben' | 'sent' | 'opened' | 'lapsed' | 'accepted' | 'revoked' | 'superseded';

/** The call's record on the conversation, written for Ben and never for the customer. */
export const CALL_RECORD_KEY = 'call_record';
/** How long Ben's call ran, in whole seconds, when the telephony side or the door says. */
export const CALL_DURATION_KEY = `${CALL_RECORD_KEY}:duration_seconds`;

/** True for the call record's key and every key under it. */
export function isCallRecordKey(key: string): boolean {
  return key === CALL_RECORD_KEY || key.startsWith(`${CALL_RECORD_KEY}:`);
}

/** Where a quote stands, as the quote's own record says. */
export type QuoteStatus = 'draft' | 'sent' | 'accepted' | 'revoked' | 'superseded' | 'expired';
