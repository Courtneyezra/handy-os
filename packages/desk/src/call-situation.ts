/**
 * Where a chat's call stands (HAO-952 part 7): one fact the desk chooses its call lines from and tells
 * the AI on every turn, instead of reading the customer's words alone. It is read from the call
 * offer's own history and the chat's turns, so there is no second record to keep true.
 *
 * "We missed them" and "they missed us" are named from the customer's side: the first is a call they
 * asked for that nobody took, the second a call we placed that they did not take.
 */
import type { CaseFile, Turn } from './case-file';

export type CallSituationKind =
  'none' | 'offered' | 'ringing' | 'connected' | 'we_missed_them' | 'they_missed_us' | 'callback_owed';

export interface CallSituation {
  kind: CallSituationKind;
  /** When the situation began (ISO), or null for `none`. */
  since: string | null;
}

/** A callback owed that nobody rang is dropped from Ben's list after this long. */
export const CALLBACK_OWED_DAYS = 3;

const isCall = (turn: Turn) => turn.channel === 'call' || turn.kind === 'call_transcript';

/** Whether a call turn landed after `at`: someone spoke to the customer, so nothing is owed. */
function spokenSince(file: CaseFile, at: string): boolean {
  const from = Date.parse(at);
  return file.turns.some((turn) => isCall(turn) && !turn.voicemail && Date.parse(turn.at) > from);
}

/** A callback the customer is still owed: we missed their call, or they asked for one when none could ring, and nobody has spoken to them since. */
export function callbackOwedAt(file: CaseFile): string | null {
  const at = file.callbackOwedAt;
  if (!at) return null;
  return spokenSince(file, at) ? null : at;
}

export function callSituation(file: CaseFile): CallSituation {
  const owed = callbackOwedAt(file);
  const offer = file.callOffer;
  const last = offer?.history.at(-1);
  if (offer?.state === 'taken' && offer.takenAs === 'now' && last?.event === 'rung_now') {
    if (spokenSince(file, last.at)) return { kind: 'connected', since: last.at };
    return { kind: 'ringing', since: last.at };
  }
  if (owed) return { kind: 'callback_owed', since: owed };
  if (offer && last) {
    if (last.event === 'ben_missed' || last.event === 'call_now_failed')
      return { kind: 'we_missed_them', since: last.at };
    if (last.event === 'customer_missed') return { kind: 'they_missed_us', since: last.at };
  }
  if (offer?.state === 'offered') return { kind: 'offered', since: offer.offeredAt };
  return { kind: 'none', since: null };
}

/** The situation in the words the AI is given as a fact each turn. */
export function callSituationWords(situation: CallSituation): string {
  switch (situation.kind) {
    case 'offered':
      return 'a call has been offered and not yet answered';
    case 'ringing':
      return 'a call to them is ringing now: nobody has answered yet, so promise nothing about it';
    case 'connected':
      return 'they have spoken to a person on this call';
    case 'we_missed_them':
      return 'they asked for a call and nobody could take it: we owe them a ring back and have said so; never say we do not book times unless they name a time';
    case 'they_missed_us':
      return 'we rang and they did not answer; a plain yes to a call rings them again';
    case 'callback_owed':
      return 'we owe them a call back and Ben has them on his ring list; never say we do not book times unless they name a time';
    case 'none':
      return 'no call is on this chat';
  }
}

/** Marks a callback owed, once: a later ask or miss leaves the first moment standing. */
export function recordCallbackOwed(file: CaseFile, at: Date): void {
  if (callbackOwedAt(file)) return;
  file.callbackOwedAt = at.toISOString();
}
