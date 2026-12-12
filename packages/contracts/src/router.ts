/**
 * The case router's vocabulary (WP1; PRD.md section 6, requirements 1 to 4). The router reads one
 * inbound message into `{intent, case_id, urgency, confidence, entities}` over the closed taxonomy
 * in `agent-tools.ts` (`ROUTER_INTENTS`, `URGENCY_LEVELS`), attaches it to a case, and says whether
 * it goes to Ben's queue before any reply beyond an acknowledgement.
 */

/**
 * Why a message never reached the router's model (PRD.md requirement 3): a known handyman's,
 * supplier's or staff member's number, a system SMS, a bounce or an auto-reply, or a web form the
 * bot check refused.
 */
export const PREFILTER_REASONS = [
  'known_handyman',
  'known_supplier',
  'known_staff',
  'system_message',
  'bounce',
  'form_bot',
  'spam_tagged',
] as const;
export type PrefilterReason = (typeof PREFILTER_REASONS)[number];

/** Who a sender is on the business's record, as the pre-filter reads it. */
export const CONTACT_KINDS = ['customer', 'landlord', 'handyman', 'supplier', 'staff', 'unknown'] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];

/**
 * Why a routed message goes to Ben's queue before any reply beyond an acknowledgement (PRD.md
 * requirement 2): a reading below the confidence floor, a complaint, safety or legal content, or an
 * urgent job.
 */
export const ROUTER_ESCALATIONS = ['low_confidence', 'complaint', 'safety', 'legal', 'urgent'] as const;
export type RouterEscalation = (typeof ROUTER_ESCALATIONS)[number];

/**
 * How a message was put on a case (WORK-PACKAGES.md WP1, "contact plus recency plus content"): no
 * case at all (not a customer's message), a new case, the one open case, one of several by its
 * content, one of several by recency, or none yet because it is still ambiguous, which asks.
 */
export const CASE_ATTACHMENTS = [
  'none',
  'new',
  'only_open',
  'by_content',
  'by_recency',
  'ambiguous',
] as const;
export type CaseAttachment = (typeof CASE_ATTACHMENTS)[number];

/**
 * The confidence floor below which a reading goes to Ben (PRD.md requirement 2). No document sets
 * the number, so it is a business setting (`ROUTER_LOW_CONFIDENCE_SETTING`, a number in 0..1) with
 * this default; recorded as an assumption in the WP1 pull request.
 */
export const DEFAULT_ROUTER_LOW_CONFIDENCE = 0.7;
export const ROUTER_LOW_CONFIDENCE_SETTING = 'router.low_confidence';

/**
 * The fixed line pointing a person to the business's WhatsApp number, as the captain approved it on
 * the golden conversations (23 Oct 2026, Q22: "(a) As drafted"), in the business's "we" (ruling 269).
 * It was the holding reply every SMS and email got (PRD.md requirement 4) until the founder's decision of 18 Nov 2026, since
 * when the desk answers SMS and email on their own channel and nothing sends it automatically. It stays
 * approved SMS copy (`@handy-os/comms` sms-policy). `{{whatsapp}}` is the business's own WhatsApp
 * number, as its sender identity holds it.
 */
export const INBOUND_HOLDING_COPY =
  "Hi, this is Handy Services. We're on WhatsApp at {{whatsapp}}, message us there and we'll get you sorted.";

/** The holding reply with the business's WhatsApp number in it. */
export function inboundHoldingBody(whatsappNumber: string): string {
  return INBOUND_HOLDING_COPY.replace('{{whatsapp}}', whatsappNumber);
}

/** The setting for how sure the router must be before the desk tags a stranger as spam, 0 to 1. */
export const SPAM_TAG_FLOOR_SETTING = 'router.spam_tag_floor';
export const DEFAULT_SPAM_TAG_FLOOR = 0.7;
