/**
 * The case router's deterministic belts (WP1; PRD.md requirement 2): a complaint, safety content,
 * legal content and an urgent job, each read in code from the message's own words beside the
 * model's reading. A belt only ever raises: it names `complaint` where the model named something
 * else, raises the urgency to its own level where the model read less, and adds an escalation. So
 * recall on complaints and on urgent jobs never rests on one model reading (the router suite's
 * recall line, EVALS.md section 5).
 *
 * One rule here lowers, and only one step: ordinary fence damage (`ordinaryFenceDamage`). Ruling 256
 * limits "cannot secure the home" to a door, lock or window, so an urgent reading of a fence down,
 * with no danger, no way blocked and no other job in the words, is held at none.
 *
 * The desk's own lexicon (complaint, refund, gas and asbestos) is read first; the patterns here add
 * what a first message to the business says that a turn inside a conversation does not.
 */
import { RE_COMPLAINT, RE_REFUND, RE_REGULATED } from '@handy-os/desk';
import type { UrgencyLevel } from '@handy-os/contracts';

const COMPLAINT = [
  /\b(?:(?:nobody|no ?one|no-one)\s+(?:never\s+)?|(?:he|she|they|your (?:man|guy|lad|fitter|handyman|engineer|worker))\s+never\s+)(?:turned|showed)\s+up\b|\b(?:didn'?t|did not|never) (?:turn|show) up\b|\bno[- ]show\b/i,
  /\b(?:you|he|she|they|your (?:man|guy|lad|fitter|handyman|engineer|worker)) (?:was|were|have been|has been|is|are|was being) (?:so |really |very |quite )?rude\b/i,
  /\b(?:you|he|she|they|your (?:fitter|handyman|worker)) left (?:\w+ ){0,3}(?:dust|mess|rubbish|debris)\b[^.?!]{0,40}\b(?:all over|everywhere)\b/i,
  /\b(?:you|he|they|your (?:man|guy|lad|fitter|handyman|engineer)) (?:have |has )?(?:damaged|broke|scratched|cracked|ruined|flooded)\b/i,
];

const SAFETY = [
  /\b(?:smell(?:s|ing)? (?:of )?gas|gas (?:smell|leak|escape))\b/i,
  /\b(?:carbon monoxide (?:leak|poisoning)|(?:co|carbon monoxide) (?:alarm|detector) (?:is |keeps )?(?:going off|sounding|beeping))\b/i,
  /\b(?:socket|outlet|switch|wiring|fuse ?box|consumer unit|appliance) (?:is |keeps )?sparking\b|\b(?:sparks|smoke) (?:from|coming from) (?:the |my |our )?(?:socket|outlet|switch|wiring|fuse ?box|consumer unit|appliance)\b|\b(?:there is|there's|I can smell|we can smell) (?:a )?(?:burning smell|smell of burning)\b|\b(?:is|are) on fire\b/i,
  /\b(?:exposed|bare|live) wir(?:e|es|ing)\b|\belectric(?:al)? shock\b/i,
  /\bceiling (?:is )?(?:coming|falling|caving) (?:down|in)\b|\b(?:wall|ceiling) has (?:just )?collapsed\b/i,
  /\b(?:wall|fence|chimney|roof|tree|ceiling|shed|gate)\b[^.?!]{0,80}\b(?:leaning over|about to (?:fall|collapse)|going to come down)\b/i,
];

const LEGAL =
  /\b(?:(?:my|our) (?:solicitor|lawyer)(?:s)? (?:says?|advises?)|(?:claim|legal action) against (?:you|your)|instructed (?:my|our|a) (?:solicitor|lawyer)\b[^.!?;]*\bagainst (?:you|your)|(?:my|our) (?:solicitor|lawyer) (?:is |are )?(?:acting|pursuing a claim) against (?:you|your)|tak(?:e|ing) (?:you|this|it) to (?:the )?(?:small claims )?court|small claims court|(?:sue|suing) (?:you|your company|your firm)|(?:hold|holding) you (?:legally )?liable|(?:you|your company|your firm) (?:are|is) (?:legally )?liable|(?:you must|you should|you need to) (?:accept|admit) liability|(?:my|our) (?:legal|consumer|statutory) rights|consumer rights act|chargeback)\b/i;

const EMERGENCY = [
  /\b(?:water|(?:the |my |our )?leak) (?:is |keeps )?(?:pouring|gushing) (?:out|through|from|into|down|over)\b|\b(?:kitchen|bathroom|house|flat|room|basement|cellar) is flooding\b/i,
  /\bwater (?:is )?(?:(?:leaking|dripping|coming|pouring|gushing) )?through (?:the|my|our) (?:\w+ )?ceiling\b/i,
  ...SAFETY.slice(0, 3),
  SAFETY[4]!,
  SAFETY[5]!,
];

const URGENT = [
  /\b(?:I(?: am|'m)|we(?: are|'re)) locked out\b|\b(?:I have|I've|we have|we've) locked (?:myself|ourselves) out\b|\bcan'?t get into (?:the|my|our) (?:house|flat|home|property)\b/i,
  /\b(?:no|(?:we are|I am) without) (?:heating|hot water|heat)\b(?! (?:issues|problems|needed|required))|\bboiler (?:has )?(?:broken|stopped|packed up|died)\b/i,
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

/** Every belt over one message's words. */
export function caseBelts(text: string): CaseBelts {
  const firstMatch = (patterns: readonly RegExp[]): string | null => {
    for (const pattern of patterns) {
      const match = pattern.exec(text);
      if (match) return match[0];
    }
    return null;
  };
  const emergency = firstMatch(EMERGENCY);
  const urgent = emergency ? null : firstMatch(URGENT);
  return {
    complaint: firstMatch([RE_REFUND, RE_COMPLAINT, ...COMPLAINT]),
    safety: firstMatch([...SAFETY, RE_REGULATED]),
    legal: firstMatch([LEGAL]),
    urgency: emergency
      ? { level: 'emergency', words: emergency }
      : urgent
        ? { level: 'urgent', words: urgent }
        : null,
  };
}

const URGENCY_RANK: Record<UrgencyLevel, number> = { none: 0, urgent: 1, emergency: 2 };

const FENCE = /\bfenc(?:e|es|ing)\b/i;

/**
 * Words that make a fence message more than ordinary damage: a structure giving way or near people,
 * a way or a vehicle in its path, a hazard named, an animal that can get out, a break-in, or another
 * job that can be urgent on its own (water, heating, gas, electrics, a door, lock or window). Any of
 * them leaves the model's reading as it is.
 */
const NOT_ORDINARY_FENCE =
  /\b(?:lean(?:s|ing)?|tilt(?:s|ing)?|about to|going to (?:fall|collapse|come down|go)|could (?:fall|collapse|come down)|might (?:fall|collapse|come down)|collaps\w*|unstable|wobbl\w*|hanging|dangling|swinging|flapping|block(?:s|ed|ing)?|road|street|pavement|footpath|path|lane|alley|drive(?:way)?|car|cars|van|vehicle|entrance|access|trapped|danger\w*|unsafe|hazard\w*|risk|injur\w*|hurt|emergency|child(?:ren)?|kids?|people|pedestrians?|school|dogs?|pets?|horses?|livestock|escap\w*|secur\w*|burglar\w*|intruders?|break[- ]?in|broken into|tree|power|electric\w*|cables?|wir(?:e|es|ing)|water|leak\w*|flood\w*|heating|boiler|gas|locks?|locked|door|window|wall|roof|chimney|ceiling)\b/i;

/**
 * Ordinary fence damage, read in code: the fence words when the message names a fence and nothing in
 * `NOT_ORDINARY_FENCE`; otherwise null. The router holds a model's `urgent` at `none` on it (ruling
 * 256: a fence down is not a home that cannot be secured). It never lowers an emergency reading, and
 * an urgency belt on the same words still raises.
 */
export function ordinaryFenceDamage(text: string): string | null {
  const fence = FENCE.exec(text);
  return fence && !NOT_ORDINARY_FENCE.test(text) ? fence[0] : null;
}

/** The higher of two urgencies. */
export function higherUrgency(a: UrgencyLevel, b: UrgencyLevel): UrgencyLevel {
  return URGENCY_RANK[a] >= URGENCY_RANK[b] ? a : b;
}
