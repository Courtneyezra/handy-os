/**
 * Shorthand the agents package's tests share: a scripted router reading, and a conversation opened
 * on the drama customer's WhatsApp number. Nothing here is real: the number is in Ofcom's drama
 * range and the name is invented.
 *
 * `readingFor` is lifted from handyservices-app `server/comms-v2/desk/router-test-helpers.ts`.
 */
import { open, type CaseFile, type Intent, type ResolveResult } from '@handy-os/desk';

type BuiltLane = 'scoping' | 'quoting' | 'scheduling' | 'service';

export const INTENT_FOR_LANE: Record<BuiltLane, Intent> = {
  scoping: 'quote_request',
  quoting: 'after_quote',
  scheduling: 'booking',
  service: 'general_question',
};

/**
 * A scripted router reading (FakeModelClient): the intents whose lanes are the ones named, primary
 * first, one subject each. Scoping is a quote request, Quoting an after-quote question, Scheduling
 * a booking and Service a general question; no lane at all is a turn the router could not classify.
 */
export function readingFor(...lanes: BuiltLane[]): {
  communication: { kind: 'none'; confidence: number };
  continuity: 'continue';
  intent: Intent | null;
  asks: Array<{ intent: Intent; words: string }>;
} {
  const first = lanes[0];
  const communication = { kind: 'none' as const, confidence: 1 };
  if (!first) return { communication, continuity: 'continue', intent: null, asks: [] };
  return {
    communication,
    continuity: 'continue',
    intent: INTENT_FOR_LANE[first],
    asks: lanes.map((l) => ({ intent: INTENT_FOR_LANE[l], words: '' })),
  };
}

/** The drama customer's WhatsApp number (Ofcom's drama range) and the key it is carried under. */
export const TEST_PHONE = '+447700900942';
export const TEST_KEY = `phone:${TEST_PHONE}` as const;

/** Who the drama customer's address resolved to: a new person, with nothing bound. */
export function testIdentity(over: Partial<Extract<ResolveResult, { ok: true }>> = {}): ResolveResult {
  return {
    ok: true,
    personId: 'p1',
    customerId: null,
    role: 'new_person',
    isNew: true,
    canonical: TEST_KEY,
    propertyId: null,
    landlordId: null,
    name: 'Sam',
    ...over,
  };
}

/** A conversation opened by one WhatsApp message from the drama customer. */
export function openedOn(text: string, at = '2026-09-11T10:00:00.000Z'): CaseFile {
  const r = open({
    identity: testIdentity(),
    channel: 'whatsapp',
    address: TEST_PHONE,
    firstTurn: { at, channel: 'whatsapp', kind: 'text', body: text, media: [] },
  });
  if (!r.ok) throw new Error(r.reason);
  return r.value;
}
