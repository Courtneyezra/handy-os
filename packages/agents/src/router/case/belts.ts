/**
 * The case router's deterministic belts (WP1; PRD.md requirement 2): a complaint, safety content,
 * legal content and an urgent job, each read in code from the message's own words beside the
 * model's reading. A belt only ever raises: it names `complaint` where the model named something
 * else, raises the urgency to its own level where the model read less, and adds an escalation. So
 * recall on complaints and on urgent jobs never rests on one model reading (the router suite's
 * recall line, EVALS.md section 5).
 *
 * The separate lowering rules, `ordinaryFenceDamage`, `contentFreeGreeting`, `scopingContinuation`
 * and `acknowledgementContinuation`, are documented in the package README's "The case router (WP1)" section.
 *
 * The desk's own lexicon (complaint, refund, gas and asbestos) is read first; the patterns here add
 * what a first message to the business says that a turn inside a conversation does not.
 */
import {
  RE_COMPLAINT,
  statedComplaintMatch,
  RE_REFUND,
  regulatedMatch,
  type SafetyEmergencyKind,
} from '@handy-os/desk';
import type { UrgencyLevel } from '@handy-os/contracts';
import { RECENCY_WINDOW_MS } from './attach';
import type { OpenCase } from './reading';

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

export function complaintStated(text: string): boolean {
  return (
    statedComplaintMatch(text) !== null || [RE_REFUND, ...COMPLAINT].some((pattern) => pattern.test(text))
  );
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
    safety: firstMatch(SAFETY) ?? regulatedMatch(text),
    legal: firstMatch([LEGAL]),
    urgency: emergency
      ? { level: 'emergency', words: emergency }
      : urgent
        ? { level: 'urgent', words: urgent }
        : null,
  };
}

/**
 * The safety emergencies, each over the belts' own patterns: a gas smell, carbon monoxide, electrical
 * danger (sparking, burning, fire, bare wires, a shock), water pouring or coming through a ceiling,
 * and a structure giving way. An urgent job that is no danger in itself (a lock-out, no heating, a
 * door that will not lock) is not one: it gets the acknowledgement, not safety advice.
 */
const SAFETY_EMERGENCIES: readonly (readonly [SafetyEmergencyKind, RegExp])[] = [
  ['gas', SAFETY[0]!],
  ['carbon_monoxide', SAFETY[1]!],
  ['electrical', SAFETY[2]!],
  ['electrical', SAFETY[3]!],
  ['water', EMERGENCY[0]!],
  ['water', EMERGENCY[1]!],
  ['structural', SAFETY[4]!],
  ['structural', SAFETY[5]!],
];

/**
 * Classify message or burst text by pattern order, with gas first even if another danger appears
 * earlier in the text: electrical advice can suggest switching power, which the gas line forbids.
 * Returns the selected kind and matching words, or null for none.
 */
export function safetyEmergencyIn(text: string): { kind: SafetyEmergencyKind; words: string } | null {
  for (const [kind, pattern] of SAFETY_EMERGENCIES) {
    const match = pattern.exec(text);
    if (match) return { kind, words: match[0] };
  }
  return null;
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
  /\b(?:lean(?:s|ing)?|tilt(?:s|ing)?|about to|going to (?:fall|collapse|come down|go)|could (?:fall|collapse|come down)|might (?:fall|collapse|come down)|collaps\w*|unstable|wobbl\w*|hanging|dangling|swinging|flapping|block(?:s|ed|ing)?|road|street|pavement|footpath|path|lane|alley|drive(?:way)?|car|cars|van|vehicle|entrance|access|steps?|obstruct\w*|(?:cannot|can[’']?t) get (?:in|out)|stuck|trapped|danger\w*|unsafe|smoke|spark\w*|fire|flames|burn\w*|help|hazard\w*|risk|injur\w*|hurt|emergency|child(?:ren)?|kids?|people|pedestrians?|school|dogs?|pets?|horses?|livestock|escap\w*|secur\w*|burglar\w*|intruders?|break[- ]?in|broken into|tree|power|electric\w*|cables?|wir(?:e|es|ing)|water|leak\w*|flood\w*|heating|boiler|gas|locks?|locked|doors?|windows?|wall|roof|chimney|ceiling)\b/i;

const FENCE_SUBJECT = String.raw`(?:(?:the|my|our|a|some|two|three|\d+) )?(?:garden )?(?:fences?|fencing)(?: (?:panels?|posts?))?`;
const FENCE_DAMAGE = String.raw`(?:(?:is|are|has|have) )?(?:down|fallen|fell|came down|blew (?:down|over)|broken|damaged|needs? (?:repairing|replacing|repair|replacement))`;
const FENCE_WEATHER = String.raw`(?: in the (?:wind|storm))?(?: last night)?`;
const ORDINARY_FENCE_CLAUSE = new RegExp(
  String.raw`^(?:${FENCE_SUBJECT} ${FENCE_DAMAGE}${FENCE_WEATHER}|(?:please |can you )?(?:repair|replace) ${FENCE_SUBJECT}|${FENCE_SUBJECT} (?:need|needs) to be (?:repaired|replaced))$`,
  'i',
);
const FENCE_FOLLOWUP =
  /^(?:(?:please |can you )?(?:repair|replace) (?:it|them)|need(?:s)? (?:repairing|replacing))$/i;
const FENCE_COURTESY = /^(?:hi|hello|thanks|thank you|many thanks)$/i;
const FENCE_POSTCODE =
  /^(?:GIR(?:\s*0AA)?|[A-PR-UWYZ][A-HK-Y]?\d[\dA-HJKPSTUW]?(?:\s*\d[ABD-HJLNP-UW-Z]{2})?)$/i;

export function ordinaryFenceDamage(text: string, location?: string | null): string | null {
  const fence = FENCE.exec(text);
  if (!fence || NOT_ORDINARY_FENCE.test(text)) return null;
  const clauses = text
    .split(/[.!?;,\n]+|\b(?:and|but)\b/i)
    .map((clause) => clause.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
  let identified = false;
  for (const clause of clauses) {
    if (ORDINARY_FENCE_CLAUSE.test(clause)) identified = true;
    else if (
      !(identified && FENCE_FOLLOWUP.test(clause)) &&
      !FENCE_COURTESY.test(clause) &&
      !FENCE_POSTCODE.test(clause) &&
      clause.toLowerCase() !== location?.trim().toLowerCase()
    )
      return null;
  }
  return identified ? fence[0] : null;
}

/** The outdoor fixtures weather breaks: guttering, a downpipe, a conservatory's or shed's roof, a fence. */
const STORM_FIXTURE =
  /\b(?:gutter(?:s|ing)?|down ?pipes?|drain ?pipes?|rain ?water pipes?|conservatory|shed|fenc(?:e|es|ing))\b/i;
/** Damage that has already happened: the storm or the wind named, or a part come off, down or away. */
const STORM_DONE = /\b(?:blew|blown|(?:came|come) (?:off|down|away)|fell|fallen)\b/i;
/**
 * Danger that is still going on beside storm damage: something loose, falling or about to fall, glass,
 * live electrics, gas, fire, water getting into the home, a person, an animal, a way or a vehicle at
 * risk, a home that cannot be secured or left. Any of them leaves the model's reading as it is.
 */
const STORM_DANGER =
  /\b(?:lean(?:s|ing)?|tilt\w*|about to|going to (?:fall|collapse|come down|go)|(?:could|might|may) (?:fall|collapse|come down)|falling|collaps\w*|unstable|wobbl\w*|loose|hanging|dangling|swinging|flapping|block(?:s|ed|ing)?|obstruct\w*|road|street|pavement|footpath|path|lane|alley|drive(?:way)?|cars?|van|vehicle|entrance|access|steps|(?:cannot|can[’']?t) get (?:in|out)|getting out|stuck|trapped|pinned|under(?:neath)?|unconscious|husband|wife|partner|person|someone|anyone|moving|danger\w*|unsafe|smoke|spark\w*|fire|flames|burn\w*|hazard\w*|risk|injur\w*|hurt|bleeding|emergency|child(?:ren)?|kids?|people|pedestrians?|neighbou?rs?|school|dogs?|pets?|escap\w*|secur\w*|burglar\w*|intruders?|break[- ]?in|broken into|power|electric\w*|cables?|wir(?:e|es|ing)|exposed|gas|glass|smash\w*|shatter\w*|pour\w*|gush\w*|flood\w*|leak\w*|ceiling|inside|indoors|(?:in|into) the (?:house|home|room|living room|lounge|kitchen|bedroom|hall)|coming in|getting in|chimney|tree|wall|locks?|locked|doors?|windows?)\b|\bhelp\s*!/i;

/**
 * Ordinary storm damage that has already happened and poses no ongoing danger (the bench, 28 Oct
 * 2026: "2 jobs due to the storm / 1) reattach the drain pipe / 2) 2 rectangle plastic roof tiles came
 * off the conservatory", read as an emergency and held for Ben): a fallen downpipe or guttering, a
 * conservatory's or shed's panels blown off, fence panels down. The fixture it names, or null.
 */
export function ordinaryStormDamage(text: string): string | null {
  const fixture = STORM_FIXTURE.exec(text);
  if (!fixture || !STORM_DONE.test(text) || STORM_DANGER.test(text)) return null;
  return fixture[0];
}

const GREETING =
  /^(?:(?:hi|hello|hey|hiya|heya|hallo|howdy)(?: there| all| ben| guys)?|good (?:morning|afternoon|evening|day)|morning|afternoon|evening)$/i;
/** What a greeting carries besides its word: punctuation, a wave or a smile, and the spaces between. */
const GREETING_TRIM = /[\s.,!?:;'’"()~*-]|\p{Extended_Pictographic}|\u200d|\ufe0f/gu;

/**
 * A greeting and nothing else ("Hi", "Hello there!", "Good morning 👋"), with no photo or video: the
 * whole message, line by line, is greeting words. Null for anything that says more, even one word
 * of a job. The model reads a greeting as `unclear` with little confidence, which is right of the
 * words and wrong of the person: from someone with no open case it is a first contact, answered with
 * the greeting line and never sent to Ben (`routeCase`).
 */
export function contentFreeGreeting(text: string, mediaCount: number): string | null {
  if (mediaCount) return null;
  const lines = text
    .split(/\n+/)
    .map((line) => line.replace(GREETING_TRIM, ' ').trim().replace(/\s+/g, ' '))
    .filter(Boolean);
  return lines.length && lines.every((line) => GREETING.test(line)) ? text.trim() : null;
}

/** Work asked for as soon as it can be done, never denied ("not urgent", "is it urgent? no"). */
const WANTED_SOON =
  /\b(?:asap|a\.s\.a\.p|as soon as (?:possible|poss|you can|you could)|(?<!(?:not|isn'?t|nothing|no|is it) )urgent(?:ly)?(?! ?\?))\b/i;

/**
 * Words asking for a job as soon as it can be done (golden conversation 128: "can you fix it asap?").
 * An urgent job that is no emergency gets the reply any job gets, and Ben a card that holds nothing
 * (ruling 278); the model reads "asap" as no urgency, so the words are read here.
 */
export function wantedSoon(text: string): string | null {
  return WANTED_SOON.exec(text)?.[0] ?? null;
}

/**
 * Words of a job that may not wait which the urgent, emergency and safety belts do not read in full: a
 * home that cannot be secured or left, fire, electrics, danger to people or animals, water beyond a
 * drip ("can't isolate it", "getting worse"), the only toilet, no heating or hot water. A model's `urgent` with none of
 * these, and no belt and no "asap", is a job that can wait (`routeCase`).
 */
const URGENT_UNREAD =
  /\b(?:(?:doors?|windows?|locks?)\b[^.!?\n]{0,30}\b(?:won[’']?t|wont|will not|can[’']?t|cannot|doesn[’']?t|does not) (?:lock|shut|close|open)|secur\w*|locked|burglar\w*|intruders?|break[- ]?in|broken into|(?:cannot|can[’']?t) get (?:in|out)|getting out|stuck|trapped|escap\w*|smoke|spark\w*|fire|flames|burn\w*|electric\w*|wir(?:e|es|ing)|sockets?|danger\w*|unsafe|hazard\w*|emergency|collaps\w*|fall(?:s|en|ing)?|fell|pavement|road|path|child(?:ren)?|kids?|dogs?|pets?|ceiling|pour\w*|gush\w*|flood\w*|burst|stop ?cock|stop tap|isolat\w*|won[’']?t stop|(?:cannot|can[’']?t) (?:stop|turn\b[^.!?\n]{0,25}\boff)|worse|no (?:running )?water|only (?:toilet|loo|bathroom)|heating|hot water)\b|\bhelp\s*!/i;

export function urgentUnread(text: string): string | null {
  return URGENT_UNREAD.exec(text)?.[0] ?? null;
}

/** The higher of two urgencies. */
export function higherUrgency(a: UrgencyLevel, b: UrgencyLevel): UrgencyLevel {
  return URGENCY_RANK[a] >= URGENCY_RANK[b] ? a : b;
}

/**
 * The stages of a case with no quote yet: still being scoped, or scoped with its quote being drafted
 * (`ready`), where the desk still takes what the customer adds to the job.
 */
const SCOPING_STAGES: ReadonlySet<string> = new Set(['first_contact', 'scoping', 'ready']);

/**
 * The case a customer's message carries on with when it can be no other: the only open case, with
 * no quote yet, with a message inside the recency window. Null when there are several, none, or the
 * one is quoted, booked, done or quiet. A correction after "I'll get your price over" on a `ready`
 * case went to Ben with the fixed acknowledgement (the captain's bench conversation, golden 03). The model reads an answer to a scoping question ("They're
 * oak", "about 90cm each", "two shelves not three") between a new enquiry and nothing to go on, and
 * marks itself unsure; the message has nowhere else to go, so the desk answers it on that case
 * (`routeCase`) rather than Ben (the local messaging bench, 22 Oct 2026).
 */
export function scopingContinuation(
  openCases: readonly OpenCase[],
  at: Date,
  opts: { scopedToo?: boolean } = { scopedToo: true },
): OpenCase | null {
  if (openCases.length !== 1) return null;
  const only = openCases[0]!;
  if (!SCOPING_STAGES.has(only.stage) || !only.lastActivityAt) return null;
  if (only.stage === 'ready' && !opts.scopedToo) return null;
  return at.getTime() - only.lastActivityAt.getTime() <= RECENCY_WINDOW_MS ? only : null;
}

/** The ready and later stages whose own customer is carried on with whatever the reading guessed. */
const OWN_CASE_STAGES: ReadonlySet<string> = new Set(['ready', 'quoted', 'accepted', 'booked', 'scheduled']);

/**
 * The case a customer's own message carries on with: the only case still being scoped
 * (`scopingContinuation`), or the only ready, quoted or booked case, at any age (firstmate,
 * 26 Oct 2026, for ruling 277: a haggle on a sent quote read at 0.5 went to Ben before the desk
 * could hold the price). Null with more than one open case, or a case that is done.
 */
export function ownCaseContinuation(openCases: readonly OpenCase[], at: Date): OpenCase | null {
  if (openCases.length !== 1) return answerContinuation(openCases, at);
  return OWN_CASE_STAGES.has(openCases[0]!.stage) ? openCases[0]! : scopingContinuation(openCases, at);
}

/**
 * Among several open cases, the one still being scoped whose last message is ours, inside the
 * recency window, when no other case has a message inside it: the customer is answering the question
 * we just asked. A returning customer scoping a new job beside a finished one had an answer read
 * unsure and held for Ben, and every later message waited with it (the live sweep, 26 Oct 2026,
 * s047; ruling 277: which job a message is about is the desk's to settle). Null otherwise.
 */
export function answerContinuation(openCases: readonly OpenCase[], at: Date): OpenCase | null {
  const recent = (c: OpenCase) =>
    !!c.lastActivityAt && at.getTime() - c.lastActivityAt.getTime() <= RECENCY_WINDOW_MS;
  const active = openCases.filter(recent);
  if (active.length !== 1) return null;
  const only = active[0]!;
  return SCOPING_STAGES.has(only.stage) && only.recent?.at(-1)?.from === 'us' ? only : null;
}

/** The words of a thanks, an ok, a cheers or a great: social or closing, asking nothing. */
const ACK_WORD = String.raw`(?:ok(?:ay)?|okey dokey|alright|all right|cool|great|lovely|brilliant|brill|perfect|fab(?:ulous)?|fantastic|super|smashing|nice one|sound|sounds (?:good|great|lovely|perfect)|that(?:['’]?s| is) (?:great|lovely|fine|perfect|brilliant|good|grand)|no worries|no problem|will do|got it|noted|understood|cheers|ta|thanks|thank you|thankyou|thx|ty|many thanks|much appreciated|appreciated)`;
/** What may follow those words: who they thank, and how much. */
const ACK_TAIL = String.raw`(?:ben|mate|so much|again|very much|a lot|then|for (?:that|this|letting me know|your help|getting back to me))`;
const ACKNOWLEDGEMENT = new RegExp(String.raw`^${ACK_WORD}(?: (?:${ACK_WORD}|${ACK_TAIL}))*$`, 'i');
/** A friendly emoji, which an acknowledgement may carry or be: any other one says more. */
const ACK_EMOJI =
  /(?:\u{1F44D}|\u{1F44C}|\u{1F64F}|\u{1F642}|\u{1F60A}|\u{1F600}|\u{1F601}|\u{263A}|\u{2764}|\u{1F44F}|\u{1F91D}|\u{2705})(?:[\u{1F3FB}-\u{1F3FF}]|\u{FE0F}|\u{200D})*/gu;

/**
 * A thanks, an ok, a cheers or a great and nothing else ("Thanks", "Ok cheers Ben", "Lovely, thank
 * you 👍"), with no photo or video and no question mark: every line and clause is those words. Null
 * for anything that says more, even "no thanks" or one word of a job. The model reads a plain thanks
 * as `unclear` with little confidence, which is right of the words and wrong of the person: it needs
 * no reply, or a short one, and never Ben (the local messaging bench, 23 Oct 2026).
 */
export function plainAcknowledgement(text: string, mediaCount: number): string | null {
  if (mediaCount || text.includes('?')) return null;
  const friendly = text.replace(ACK_EMOJI, ' ');
  if (/\p{Extended_Pictographic}/u.test(friendly)) return null;
  const clauses = friendly
    .split(/[\n.,!;:]+|\band\b/i)
    .map((clause) => clause.replace(/[\s"()~*-]+/g, ' ').trim())
    .filter(Boolean);
  if (!clauses.length) return friendly === text ? null : text.trim();
  return clauses.every((clause) => ACKNOWLEDGEMENT.test(clause)) ? text.trim() : null;
}

/**
 * The case a plain acknowledgement carries on with: the only open case, whatever its stage and
 * however long ago its last message. Null when there are several or none, which stay with the
 * rules as they stand. A thanks after "I'll send the quote over" on a `ready` case went to Ben with
 * the fixed acknowledgement, since only a case still being scoped carried on (`scopingContinuation`).
 */
export function acknowledgementContinuation(openCases: readonly OpenCase[]): OpenCase | null {
  return openCases.length === 1 ? openCases[0]! : null;
}

/** An isolated electrical incident's damage update, with no fresh danger in its words. */
export function isolatedElectricalFollowup(text: string, openCases: readonly OpenCase[]): boolean {
  if (openCases.length !== 1) return false;
  const recent = openCases[0]!.recent ?? [];
  return (
    recent.some((turn) => turn.from === 'customer' && safetyEmergencyIn(turn.words)?.kind === 'electrical') &&
    recent.some((turn) => turn.from === 'us' && /switch the power off at the fuse box/i.test(turn.words)) &&
    /\bpower(?:['’]s| is) off at the fuse box\b/i.test(text) &&
    /\bplaster\b[^.!?]*\bsocket\b[^.!?]*\b(?:scorched|cracked)\b/i.test(text) &&
    !Object.values(caseBelts(text)).some(Boolean)
  );
}

export function containedDrip(text: string): boolean {
  return /\b(?:drip\w*|only when|(?:bucket|towel) under|isolated|turned off|(?:at|from|just) the valve)\b/i.test(
    text,
  );
}
