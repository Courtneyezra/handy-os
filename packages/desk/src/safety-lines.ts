/**
 * The fixed safety lines (ruling 256: an emergency gets quick safety advice and goes to Ben). A
 * safety emergency is read in code from the customer's words (@handy-os/agents `safetyEmergencyIn`,
 * the case router's belts), and the line for its kind goes with no model writing it: on the desk's
 * emergency turn (@handy-os/agents `emergencyIn`), on the case router's escalation (the desk's
 * `router_escalation` branch and the worker's router reply), in place of the bare acknowledgement,
 * and on the lead agent's turn.
 *
 * Beside it goes the push to ring us (ruling 279, the captain, 26 Oct 2026: "push user to call us
 * just incase ... but still proceed with messaging"): the business's own number, as its sender
 * identity for calls holds it, never written here. With no number of its own, nothing is said about
 * ringing us.
 *
 * A safety line is the one reply allowed two things every other reply is refused: an official
 * emergency number (no phone number otherwise, PRD.md section 7, rule 6), and immediate-action
 * wording such as "now" (no time the diary did not give otherwise). The lead agent's `send_message`
 * grants both only to a reply that is exactly one of these lines. The desk's figure and date guards
 * exclude an unchanged safety line supplied in `fixedLines`; any words beside it remain checked.
 */
import type { FixedLine } from './fixed-lines';

/** A safety emergency's kind: what the fixed safety line for it tells the customer to do first. */
export type SafetyEmergencyKind =
  'gas' | 'carbon_monoxide' | 'electrical' | 'water' | 'structural' | 'injury';

/** The National Gas Emergency Service, for a gas smell or carbon monoxide. */
export const NATIONAL_GAS_EMERGENCY_NUMBER = '0800 111 999';

/** The official emergency numbers a safety line may carry, and only a safety line. */
export const OFFICIAL_EMERGENCY_NUMBERS: readonly string[] = [NATIONAL_GAS_EMERGENCY_NUMBER, '999'];

export const SAFETY_LINES: Readonly<Record<SafetyEmergencyKind, string>> = {
  gas: `Please don't use any switches, flames or appliances, open the doors and windows, and get everyone outside now. Once you're outside, call the National Gas Emergency Service on ${NATIONAL_GAS_EMERGENCY_NUMBER}.`,
  carbon_monoxide: `Please open the doors and windows, turn off any gas appliances if you can, and get everyone outside into fresh air now. Call the National Gas Emergency Service on ${NATIONAL_GAS_EMERGENCY_NUMBER}, and 999 if anyone feels unwell.`,
  electrical:
    "Please keep everyone away from it and, if it's safe to, switch the power off at the fuse box now. If there's smoke or fire, get everyone outside and call 999. It needs an electrician.",
  water:
    "Please turn the water off at the stopcock now, usually under the kitchen sink, and keep away from any lights or sockets near the water. If the water is near the electrics, switch the power off at the fuse box only if it's safe to.",
  structural:
    "Please keep everyone well away from it now, and don't try to move or prop it up yourself. If anyone is hurt or it's blocking a road or path, call 999.",
  // Someone hurt, signed as drafted (ruling 285, the captain, 28 Oct 2026).
  injury: 'If anyone is hurt, call 999 now, and keep everyone clear of it.',
};

/** The sentence that follows a water emergency's line when the tenant's home file holds a stopcock (./tenant-home.ts). */
export const STOPCOCK_PREFIX = 'Our file for your home has the stopcock at: "';
export const STOPCOCK_SUFFIX = '".';

/** Whether a paragraph is that sentence, which the SMS gate lets ride beside a fixed emergency reply. */
export const isStopcockSentence = (text: string): boolean =>
  text.startsWith(STOPCOCK_PREFIX) && text.endsWith(STOPCOCK_SUFFIX);

/**
 * Whether a reply is exactly one of the fixed safety lines, or the water line with that sentence
 * after it. The sentence carries no figure by construction (`stopcockSentence`).
 */
export function isSafetyLine(text: string): boolean {
  const whole = text.trim();
  if ((Object.values(SAFETY_LINES) as string[]).includes(whole)) return true;
  const at = whole.lastIndexOf('\n\n');
  return (
    at > 0 && whole.slice(0, at).trim() === SAFETY_LINES.water && isStopcockSentence(whole.slice(at).trim())
  );
}

/** A safety line's words with the official emergency numbers taken out, for the contact-detail check. */
export function withoutEmergencyNumbers(text: string): string {
  return OFFICIAL_EMERGENCY_NUMBERS.reduce((words, number) => words.replaceAll(number, ''), text);
}

/** A safety line's words with its immediate-action wording taken out, for the date and time check. */
export function withoutImmediateAction(text: string): string {
  return text.replace(/\bnow\b/gi, '');
}

/**
 * The push to ring us (ruling 279), after the safety line: gas's line says to get outside first, so
 * it asks for the ring once they are safe. `number` is the business's own, in E.164.
 */
export function ringUsLineText(number: string): string {
  return `As soon as you're safe, give us a ring on ${spokenPhone(number)} and we'll talk you through it.`;
}

/**
 * A UK number as people write it: a mobile as "07700 900090", a five-figure area code as
 * "01632 960811", a four-figure one (011x, 01x1) as four, three and four figures, and a London one
 * (02x) as three, four and four. Any other number as it is stored.
 */
export function spokenPhone(e164: string): string {
  const uk = /^\+44(\d{9,10})$/.exec(e164.replace(/\s+/g, ''));
  if (!uk) return e164;
  const n = `0${uk[1]}`;
  if (/^02/.test(n)) return `${n.slice(0, 3)} ${n.slice(3, 7)} ${n.slice(7)}`;
  if (/^01(?:1|\d1)/.test(n)) return `${n.slice(0, 4)} ${n.slice(4, 7)} ${n.slice(7)}`;
  return `${n.slice(0, 5)} ${n.slice(5)}`;
}

/** The fixed line for a safety emergency, as the desk sends it. */
export function safetyLine(kind: SafetyEmergencyKind): FixedLine {
  return { kind: 'safety', text: SAFETY_LINES[kind], kbId: null };
}
