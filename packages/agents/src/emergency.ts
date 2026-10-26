/**
 * An emergency in a customer's words, and whether a call already covered it (rulings 256, 279).
 *
 * What counts is read in code, never by a model: a safety emergency of the case router's belts
 * (`safetyEmergencyIn`: a gas smell, carbon monoxide, electrical danger, water pouring or through a
 * ceiling, a structure giving way), which has its fixed safety line, and otherwise one of ruling
 * 256's emergencies (@handy-os/desk `emergencyOf`: a leak or flood, electrical danger, a home that
 * cannot be secured, no water or the only toilet, a lock-out), which has its short advice.
 *
 * A conversation that began with a call that connected is not an emergency for the job that call
 * covered (the captain, 26 Oct 2026, on ruling 279: "if came from a call and sent a whatsapp
 * tempplate to iniate conversation it would be appart that its not an emergency"): they have just
 * spoken to us. The rule is kept simple and errs towards safety. A call connected when a fact on the
 * conversation is call-confirmed (Ben's confirmed facts, or the post-call reading of a completed
 * call; a voicemail confirms nothing). Coverage requires the same affirmative report from the call; uncertain or changed reports are new.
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

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export function emergenciesCoveredByCall(file: CaseFile, text?: string): EmergencyKind[] {
  const latest = text ?? file.turns.findLast((turn) => turn.direction === 'inbound')?.body ?? '';
  const emergency = emergencyIn(latest);
  if (!emergency || !latest.trim()) return [];
  const confirmed = file.facts.filter((fact) => fact.source.kind === 'thread' && fact.source.callConfirmed);
  const covered = confirmed.some((fact) => {
    if (fact.source.kind !== 'thread') return false;
    const turnId = fact.source.turnId;
    const turn = file.turns.find((turn) => turn.id === turnId);
    return turn?.body.split(/[.!?\n]+/).some((sentence) => {
      const words = sentence.replace(/^(?:customer|caller|ben):\s*/i, '').trim();
      return (
        !/\b(?:no|not|never|without|denies|denied)\b|n['’]t\b/i.test(words) &&
        emergencyIn(words)?.kind === emergency.kind &&
        plain(words) === plain(latest)
      );
    });
  });
  return covered ? [emergency.kind] : [];
}

export function coveredByCall(file: CaseFile, emergency: Pick<Emergency, 'kind'>, text?: string): boolean {
  return emergenciesCoveredByCall(file, text).includes(emergency.kind);
}
