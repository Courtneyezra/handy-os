/**
 * The fixed safety lines (ruling 256: an emergency gets quick safety advice and goes to Ben). A
 * safety emergency is read in code from the customer's words (@handy-os/agents `safetyEmergencyIn`,
 * the case router's belts), and the line for its kind goes with no model writing it: on the case
 * router's escalation (the desk's `router_escalation` branch and the worker's router reply), in place
 * of the bare acknowledgement, and on the lead agent's turn, where nothing is scoped.
 *
 * A safety line is the one reply allowed two things every other reply is refused: an official
 * emergency number (no phone number otherwise, PRD.md section 7, rule 6), and immediate-action
 * wording such as "now" (no time the diary did not give otherwise). The lead agent's `send_message`
 * grants both only to a reply that is exactly one of these lines. The desk's figure and date guards
 * exclude an unchanged safety line supplied in `fixedLines`; any words beside it remain checked.
 */
import type { FixedLine } from './fixed-lines';

/** A safety emergency's kind: what the fixed safety line for it tells the customer to do first. */
export type SafetyEmergencyKind = 'gas' | 'carbon_monoxide' | 'electrical' | 'water' | 'structural';

/** The National Gas Emergency Service, for a gas smell or carbon monoxide. */
export const NATIONAL_GAS_EMERGENCY_NUMBER = '0800 111 999';

/** The official emergency numbers a safety line may carry, and only a safety line. */
export const OFFICIAL_EMERGENCY_NUMBERS: readonly string[] = [NATIONAL_GAS_EMERGENCY_NUMBER, '999'];

export const SAFETY_LINES: Readonly<Record<SafetyEmergencyKind, string>> = {
  gas: `Please don't use any switches, flames or appliances, open the doors and windows, and get everyone outside now. Once you're outside, call the National Gas Emergency Service on ${NATIONAL_GAS_EMERGENCY_NUMBER}. I've let Ben know.`,
  carbon_monoxide: `Please open the doors and windows, turn off any gas appliances if you can, and get everyone outside into fresh air now. Call the National Gas Emergency Service on ${NATIONAL_GAS_EMERGENCY_NUMBER}, and 999 if anyone feels unwell. I've let Ben know.`,
  electrical:
    "Please keep everyone away from it and, if it's safe to, switch the power off at the fuse box now. If there's smoke or fire, get everyone outside and call 999. It needs an electrician, and I've let Ben know.",
  water:
    "Please turn the water off at the stopcock now, usually under the kitchen sink, and keep away from any lights or sockets near the water. If the water is near the electrics, switch the power off at the fuse box only if it's safe to. I've let Ben know.",
  structural:
    "Please keep everyone well away from it now, and don't try to move or prop it up yourself. If anyone is hurt or it's blocking a road or path, call 999. I've let Ben know.",
};

/** Whether a reply is exactly one of the fixed safety lines. */
export function isSafetyLine(text: string): boolean {
  return (Object.values(SAFETY_LINES) as string[]).includes(text.trim());
}

/** A safety line's words with the official emergency numbers taken out, for the contact-detail check. */
export function withoutEmergencyNumbers(text: string): string {
  return OFFICIAL_EMERGENCY_NUMBERS.reduce((words, number) => words.replaceAll(number, ''), text);
}

/** A safety line's words with its immediate-action wording taken out, for the date and time check. */
export function withoutImmediateAction(text: string): string {
  return text.replace(/\bnow\b/gi, '');
}

/** The fixed line for a safety emergency, as the desk sends it. */
export function safetyLine(kind: SafetyEmergencyKind): FixedLine {
  return { kind: 'safety', text: SAFETY_LINES[kind], kbId: null };
}
