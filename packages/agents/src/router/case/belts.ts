/**
 * The case router's deterministic belts (WP1; PRD.md requirement 2): a complaint, safety content,
 * legal content and an urgent job, each read in code from the message's own words beside the
 * model's reading. A belt only ever raises: it names `complaint` where the model named something
 * else, raises the urgency to its own level where the model read less, and adds an escalation. So
 * recall on complaints and on urgent jobs never rests on one model reading (the router suite's
 * recall line, EVALS.md section 5).
 *
 * The desk's own lexicon (complaint, refund, gas and asbestos) is read first; the patterns here add
 * what a first message to the business says that a turn inside a conversation does not.
 */
import { complaintMatch, refundMatch, regulatedMatch } from '@handy-os/desk';
import type { UrgencyLevel } from '@handy-os/contracts';

const COMPLAINT = [
  /\b(?:unacceptable|disgraceful|appalling|shoddy|shocking service|terrible service|poor service|cowboys?)\b/i,
  /\b(?:(?:nobody|no ?one|no-one)\s+(?:never\s+)?|(?:he|she|they|your (?:man|guy|lad|fitter|handyman|engineer|worker))\s+never\s+)(?:turned|showed)\s+up\b|\b(?:didn'?t|did not|never) (?:turn|show) up\b|\bno[- ]show\b/i,
  /\btook (?:the|a) (?:day|morning|afternoon) off\b/i,
  /\b(?:was|were|been|is|being) (?:so |really |very |quite )?rude\b/i,
  /\bnot (?:happy|pleased|satisfied) (?:with|about)\b|\bvery disappointed\b|\blet (?:me|us) down\b/i,
  /\b(?:make|making|file|raise|lodge|put in) a (?:formal )?complaint\b|\bwant to complain\b/i,
  /\bleft (?:\w+ ){0,3}(?:dust|mess|rubbish|debris)\b[^.?!]{0,40}\b(?:all over|everywhere)\b/i,
  /\b(?:you|he|they|your (?:man|guy|lad|fitter|handyman|engineer)) (?:have |has )?(?:damaged|broke|scratched|cracked|ruined|flooded)\b/i,
];

const SAFETY = [
  /\b(?:smell(?:s|ing)? (?:of )?gas|gas (?:smell|leak|escape))\b/i,
  /\b(?:carbon monoxide|co alarm|co detector)\b/i,
  /\b(?:sparking|sparks (?:from|coming)|smoke (?:from|coming)|burning smell|smell of burning|on fire|caught fire)\b/i,
  /\b(?:exposed|bare|live) wir(?:e|es|ing)\b|\belectric(?:al)? shock\b/i,
  /\bceiling (?:is )?(?:coming|falling|caving) (?:down|in)\b|\b(?:wall|ceiling) (?:has )?collapsed\b/i,
];

const LEGAL =
  /\b(?:solicitors?|lawyers?|legal action|take (?:you|this|it) to court|small claims|sue|suing|trading standards|ombudsman|citizens advice|liable|liability|(?:my|our) (?:legal|consumer|statutory) rights|consumer rights act|chargeback)\b/i;

const EMERGENCY = [
  /\b(?:pouring|gushing|flooding)\b/i,
  /\b(?:water|leak\w*|dripping|coming) (?:\w+ )?through (?:the|my|our) (?:\w+ )?ceiling\b/i,
  ...SAFETY.slice(0, 3),
  SAFETY[4]!,
];

const URGENT = [
  /\blocked (?:myself |ourselves )?out\b|\bcan'?t get into (?:the|my|our) (?:house|flat|home|property)\b/i,
  /\b(?:no|without) (?:heating|hot water|heat)\b|\bboiler (?:has )?(?:broken|stopped|packed up|died)\b/i,
  /\b(?:can'?t|cannot|unable to) (?:get|turn) (?:the )?(?:stop ?cock|stop tap|mains|water off)\b|\bstop ?cock (?:won'?t|will not) turn\b|\b(?:can'?t|cannot|won'?t) stop (?:the )?(?:water|leak)\b/i,
  /\b(?:front |back )?(?:door|window) (?:won'?t|will not|doesn'?t|does not) (?:lock|close|shut)\b/i,
  SAFETY[3]!,
];

export interface CaseBelts {
  /** Words saying they are unhappy with us or our work, or want money back. */
  complaint: string | null;
  /** Gas, carbon monoxide, fire, live wiring, a structure giving way; and regulated gas or asbestos work. */
  safety: string | null;
  /** A solicitor, a court, trading standards, their legal rights. */
  legal: string | null;
  /** The urgency the words carry on their own, and the words. */
  urgency: { level: Exclude<UrgencyLevel, 'none'>; words: string } | null;
}

const firstMatch = (res: readonly RegExp[], text: string): string | null => {
  for (const re of res) {
    const m = re.exec(text);
    if (m) return m[0];
  }
  return null;
};

/** Every belt over one message's words. */
export function caseBelts(text: string): CaseBelts {
  const emergency = firstMatch(EMERGENCY, text);
  const urgent = emergency ? null : firstMatch(URGENT, text);
  return {
    complaint: refundMatch(text) ?? complaintMatch(text) ?? firstMatch(COMPLAINT, text),
    safety: firstMatch(SAFETY, text) ?? regulatedMatch(text),
    legal: LEGAL.exec(text)?.[0] ?? null,
    urgency: emergency
      ? { level: 'emergency', words: emergency }
      : urgent
        ? { level: 'urgent', words: urgent }
        : null,
  };
}

const URGENCY_RANK: Record<UrgencyLevel, number> = { none: 0, urgent: 1, emergency: 2 };

/** The higher of two urgencies. */
export function higherUrgency(a: UrgencyLevel, b: UrgencyLevel): UrgencyLevel {
  return URGENCY_RANK[a] >= URGENCY_RANK[b] ? a : b;
}
