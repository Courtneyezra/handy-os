/**
 * An emergency in a customer's words, and whether a call already covered it (rulings 256, 273).
 *
 * What counts is read in code, never by a model: a safety emergency of the case router's belts
 * (`safetyEmergencyIn`: a gas smell, carbon monoxide, electrical danger, water pouring or through a
 * ceiling, a structure giving way), which has its fixed safety line, and otherwise one of ruling
 * 256's emergencies (@handy-os/desk `emergencyOf`: a leak or flood, electrical danger, a home that
 * cannot be secured, no water or the only toilet, a lock-out), which has its short advice.
 *
 * A conversation that began with a call that connected is not an emergency for the job that call
 * covered (the captain, 26 Oct 2026, on ruling 273: "if came from a call and sent a whatsapp
 * tempplate to iniate conversation it would be appart that its not an emergency"): they have just
 * spoken to us. The rule is kept simple and errs towards safety. A call connected when a fact on the
 * conversation is call-confirmed (Ben's confirmed facts, or the post-call reading of a completed
 * call; a voicemail confirms nothing). The call covered an emergency when its words, or the job it
 * confirmed, name the same kind of trouble: water for a leak, gas for a gas smell, and so on. Any
 * other kind is new (a gas smell after a call about a leak), and a new emergency is answered as any
 * written one is, whatever was said on the call.
 */
import {
  emergencyOf,
  SAFETY_LINES,
  type CaseFile,
  type EmergencyAdviceKind,
  type SafetyEmergencyKind,
} from '@handy-os/desk';
import { safetyEmergencyIn } from './router/case/belts';

export type EmergencyKind = SafetyEmergencyKind | EmergencyAdviceKind;

export interface Emergency {
  kind: EmergencyKind;
  /** The fixed safety line for it (`SAFETY_LINES`), else ruling 256's short advice. */
  advice: string;
  /** The safety emergency whose fixed line `advice` is; null for ruling 256's advice. */
  safety: SafetyEmergencyKind | null;
}

/** The emergency the words name, gas first, or null. */
export function emergencyIn(text: string): Emergency | null {
  const safety = safetyEmergencyIn(text);
  if (safety) return { kind: safety.kind, advice: SAFETY_LINES[safety.kind], safety: safety.kind };
  const other = emergencyOf(text);
  return other ? { kind: other.kind, advice: other.advice, safety: null } : null;
}

/** Ruling 256's advice that only says we can talk them through it: the push to ring us says it better. */
export const CALL_ONLY_ADVICE: ReadonlySet<EmergencyKind> = new Set(['no_water', 'locked_out', 'other']);

/**
 * The words that name each kind of trouble on a call, whatever the customer's exact phrasing was.
 * Each names the trouble, not the work around it (sockets, a door, a boiler), so a call about
 * ordinary work never covers an emergency in the same room.
 */
const NAMED_ON_A_CALL: Readonly<Record<EmergencyKind, RegExp>> = {
  gas: /\b(?:gas (?:smell|leak)|smell(?:s|ing)? (?:of )?gas|carbon monoxide|co alarm)\b/i,
  carbon_monoxide: /\b(?:carbon monoxide|co alarm)\b/i,
  electrical:
    /\b(?:spark\w*|burn(?:ing|t)|smok\w*|scorch\w*|exposed (?:electrical )?wir\w*|electric shock)\b/i,
  water: /\b(?:leak\w*|flood\w*|burst|pour\w*|gush\w*|stop ?cock)\b/i,
  structural: /\b(?:collaps\w*|cav(?:e|ed|ing) in|giving way|fall(?:en|ing) (?:in|down))\b/i,
  security:
    /\b(?:(?:can(?:no|'|’)?t|won(?:'|’)?t|will not) (?:lock|secure|shut)|break[- ]?in|broken into|burgl\w*)\b/i,
  no_water: /\b(?:no (?:running )?water|only toilet)\b/i,
  locked_out: /\b(?:locked (?:myself |ourselves |us )?out|can(?:no|'|’)?t get (?:back )?in)\b/i,
  other: /\bemergency\b/i,
};

/** The words of the calls that connected on this conversation, and the jobs they confirmed. */
function connectedCallWords(file: CaseFile): string | null {
  const confirmed = file.facts.filter((f) => f.source.kind === 'thread' && f.source.callConfirmed);
  if (!confirmed.length) return null;
  const callTurns = new Set(confirmed.map((f) => (f.source.kind === 'thread' ? f.source.turnId : '')));
  return [
    ...file.turns.filter((t) => callTurns.has(t.id)).map((t) => t.body),
    ...confirmed.filter((f) => f.key === 'job_type').map((f) => f.value),
  ].join('\n');
}

/** The kinds of emergency a connected call on this conversation already covered; empty with none. */
export function emergenciesCoveredByCall(file: CaseFile): EmergencyKind[] {
  const words = connectedCallWords(file);
  if (!words) return [];
  return (Object.keys(NAMED_ON_A_CALL) as EmergencyKind[]).filter((kind) =>
    NAMED_ON_A_CALL[kind].test(words),
  );
}

/** Whether a connected call on this conversation already covered this emergency. */
export function coveredByCall(file: CaseFile, emergency: Pick<Emergency, 'kind'>): boolean {
  return emergenciesCoveredByCall(file).includes(emergency.kind);
}
