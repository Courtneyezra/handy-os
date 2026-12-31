/**
 * A person's own words to a customer: a reply typed at the desk, or the assigned handyman's message
 * through the business number.
 *
 * Two people, two rules, and the difference is the captain's:
 *
 *   The desk's operator   their own words carry their own authority and no verdicts (ruling 43):
 *                         the guards exist to hold the AI's words to what it was given, and a
 *                         person who runs the business answers for what they type.
 *   The assigned handyman "free messages through the business number, recorded on the job, with
 *                         the desk's full safety checks applied to them" (ruling 262, which
 *                         supersedes 101 for this system; the captain's choice of 5 Oct 2026 on the
 *                         plan's Q2: "FULL AI checks"). So every guard the desk's own reply passes
 *                         is run over his words. Bringing a thing to this job, a clock time or a
 *                         same-day arrival, how the work is going, and a polite sign-off are his
 *                         to say. Still refused: a figure that is not a line of the live quote, a
 *                         day the diary did not give ("tomorrow" included), a guarantee or an
 *                         admission of fault, a claim about the business a reviewed row does not
 *                         carry, anything regulated, a day-of-job question before the quote is
 *                         accepted, and a part held for a person. Beside them, one check that is
 *                         his alone: his message carries no phone number, no email address and no
 *                         offer to pay him directly (cash, a transfer, his bank details), because
 *                         every contact goes through the business number, the customer pays Handy,
 *                         and his own number is never shown.
 *                         A price is allowed only when it is a figure of the live quote, cited for
 *                         that check and not written onto the conversation. An approved template
 *                         (one of his signed quick messages) may go when WhatsApp is shut; free
 *                         text may not, and it does not go by SMS instead (ruling 34).
 *
 * Nothing here sends. A message leaves only through the outbound gate (@handy-os/comms), under the
 * sender-registry row for who typed it (`desk.human_reply`, `contractor.message`), and the gate
 * decides the window, the opt-out ledger and whether this handyman is assigned to this customer.
 * This file is what stands in front of that: `checkPersonMessage` says whether the words may be
 * handed to the gate and how they are laid out, and `landPersonMessage` records them on the
 * conversation once the gate says they went. A refused message is never rewritten for him: he is
 * told which check refused it and types it again.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/human-reply.ts`, which carried the operator's
 * reply alone; the handyman's checks are new with ruling 262.
 */
import { closeStaffSuggestions } from './staff-suggestion';
import type { Actor } from '@handy-os/contracts';
import {
  appendTurn,
  partyOf,
  recordFact,
  recordSend,
  measureSend,
  type CaseFile,
  type CaseFileDeps,
  type Outcome,
  type RenderedBubble,
  type ReplyChannel,
  type Turn,
} from './case-file';
import type { GuardName, GuardVerdict } from './desk-types';
import type { FixedLine } from './fixed-lines';
import { runGuards, type KbRow } from './guards';
import { chooseChannel, render, windowOf, type WindowState } from './render';

/** Who typed the words: someone running the desk, or the handyman assigned to the customer's job. */
export type PersonSender = 'desk.human_reply' | 'contractor.message';

export interface PersonMessageInput {
  file: CaseFile;
  /** The customer the words are for. */
  partyId: string;
  /** The words, exactly as typed. */
  words: string;
  /** The sender-registry row they leave under. */
  sender: PersonSender;
  /** The person behind them: `party:<uuid>`. */
  approver: Actor;
  /** The channel to answer on; by default where the customer last wrote. */
  channel?: ReplyChannel;
  /** Reviewed knowledge-base rows a claim about the business may stand on. */
  kbRows?: KbRow[];
  /** The quotes a figure may be read from right now. */
  liveQuoteRefs?: ReadonlySet<string>;
  /**
   * Figures of the live quote, cited for this check only. A price in his words is allowed when it
   * is one of these. They are not written onto the conversation: the check works on a copy.
   */
  quoteFigures?: readonly { quoteRef: string; line: string; amount: string }[];
  /**
   * Signed lines the words include, such as a quick preset. The guards that police the desk's own
   * wording skip them. A figure or a date in one is still read.
   */
  fixedLines?: readonly FixedLine[];
  /**
   * The words are an approved template, so a shut WhatsApp window does not refuse them. Every
   * content check still runs. Free text stays refused while the window is shut (ruling 34).
   */
  approvedTemplate?: boolean;
  now?: Date;
}

export type PersonMessageCheck =
  | {
      ok: true;
      channel: ReplyChannel;
      window: WindowState;
      /** The words laid out for the channel, as typed: nothing reflowed, reworded or wrapped. */
      bubbles: RenderedBubble[];
      /** The guards' verdicts on a handyman's message; null for the operator, whose words carry none. */
      guards: Record<GuardName, GuardVerdict> | null;
    }
  | {
      ok: false;
      /** Why it may not go, one line per refusal, each naming the check. */
      failures: string[];
      guards: Record<GuardName, GuardVerdict> | null;
    };

/** A phone number as a person types one: eleven digits from 0, or an international number, with or without its + or 00, with any spacing; or a wa.me link. */
const RE_PHONE =
  /(?:\+|\b00)\s?\d(?:[\s().-]?\d){8,13}\b|\b0\d(?:[\s().-]?\d){8,9}\b|\b44(?:[\s().-]?\d){9,11}\b|\bwa\.me\/\S*/i;
const RE_EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/i;
/** A handle on another service, offered as a way to reach him. */
const RE_OFF_PLATFORM =
  /\b(?:my (?:number|mobile|cell|whats ?app|email|insta(?:gram)?|facebook)|(?:text|call|ring|message|email|whats ?app) me (?:direct(?:ly)?|(?:on|at) my(?: (?:number|mobile|cell|whats ?app|email|insta(?:gram)?|facebook))?))\b/i;
/** Paying him directly, in cash or any other way: a transfer, his bank details, a payment app. The customer pays Handy. */
const RE_CASH =
  /\b(?:cash|bank transfer|(?:pay|paying|transfer|send)(?: (?:it|the money|that))?(?: to)? me (?:direct(?:ly)?|in person|personally)|(?:my|the) (?:bank|account) details|sort code|account number|pay ?pal|revolut|monzo)\b/i;

/**
 * A way to reach somebody that is not the business number, in a handyman's message: a phone number,
 * an email address, or an invitation to contact him directly. The match, or null.
 */
export function contactDetailIn(words: string): string | null {
  return (RE_PHONE.exec(words) ?? RE_EMAIL.exec(words) ?? RE_OFF_PLATFORM.exec(words))?.[0]?.trim() ?? null;
}

/**
 * Whether a person's words may be handed to the gate, and how they are laid out. Refuses no words,
 * a party not on the conversation, a channel that cannot carry them, and a shut WhatsApp window
 * unless the words are an approved template (ruling 34: free text does not go by SMS instead). A
 * handyman's message is refused on any guard it fails, on a contact detail, and on cash (ruling 262).
 */
export function checkPersonMessage(input: PersonMessageInput): PersonMessageCheck {
  const now = input.now ?? new Date();
  const refuse = (
    failures: string[],
    guards: Record<GuardName, GuardVerdict> | null = null,
  ): PersonMessageCheck => ({
    ok: false,
    failures,
    guards,
  });
  const words = input.words.trim();
  if (!words) return refuse(['there are no words to send']);
  const party = partyOf(input.file, input.partyId);
  if (!party) return refuse(['the customer is not a party on this conversation']);
  const lastInbound = input.file.turns.findLast(
    (t) => t.direction === 'inbound' && t.partyId === party.personId,
  );
  const choice = input.channel
    ? (() => {
        const c = party.channels.find((x) => x.kind === input.channel);
        return c
          ? ({ ok: true, channel: input.channel!, address: c.address } as const)
          : ({ ok: false, reason: `the customer has no ${input.channel} address` } as const);
      })()
    : chooseChannel(party, lastInbound ?? null, now);
  if (!choice.ok) return refuse([choice.reason]);
  const window = windowOf(party, choice.channel, now);
  if (window.state === 'shut' && !input.approvedTemplate)
    return refuse([
      `the ${choice.channel} window is shut, so only an approved template may go: ${window.reason}`,
    ]);
  const rendered = render(choice.channel, words, { asTyped: true, name: party.name });
  if (!rendered.ok)
    return refuse([
      rendered.reason === 'ceiling'
        ? `the message is too long for one ${choice.channel} message`
        : 'the message is empty',
    ]);

  // The operator's own words carry their own authority and no verdicts (ruling 43).
  if (input.sender === 'desk.human_reply')
    return { ok: true, channel: choice.channel, window, bubbles: rendered.bubbles, guards: null };

  // The handyman's: the desk's full safety checks (ruling 262), over his words as typed.
  // The quote's figures are cited on a copy, so a passing price is not written onto the conversation.
  const file = structuredClone(input.file);
  const checked = partyOf(file, input.partyId) ?? party;
  const liveQuoteRefs = new Set(input.liveQuoteRefs ?? []);
  const factIds: string[] = [];
  for (const figure of input.quoteFigures ?? []) {
    liveQuoteRefs.add(figure.quoteRef);
    const kept = recordFact(
      file,
      {
        key: `quote_line:${figure.line}`,
        value: figure.amount,
        source: { kind: 'quote_line', quoteRef: figure.quoteRef, line: figure.line },
        by: input.approver,
        liveQuoteRefs,
      },
      { now: () => now },
    );
    if (kept.ok) factIds.push(kept.value.id);
  }
  const turn: Turn =
    lastInbound ??
    ({
      id: 'no-customer-turn',
      at: now.toISOString(),
      channel: choice.channel,
      direction: 'inbound',
      partyId: party.personId,
      kind: 'text',
      body: '',
      media: [],
      runId: null,
      approver: null,
    } satisfies Turn);
  const outcome = runGuards({
    file,
    party: checked,
    turn,
    reply: words,
    factIds,
    kbIds: (input.kbRows ?? []).map((r) => r.id),
    kbRows: input.kbRows ?? [],
    fixedLines: [...(input.fixedLines ?? [])],
    proposedSubject: null,
    // A person acting on the thread is a fresh licence to speak, so the one-reply guard counts nothing against him.
    prompted: 'human_action',
    // His own message: ordinary job speech is not the composer's invented claim (guards.ts `speaker`).
    speaker: 'handyman',
    liveQuoteRefs,
    composed: words,
    // The length budget is the desk's own voice (ruling 160): his message has none, and every other guard still runs.
    shape: null,
  });
  const failures = [...outcome.failures];
  const contact = contactDetailIn(words);
  if (contact)
    failures.push(
      `contact_detail: the message carries a way to reach you outside the business number ("${contact}"); every contact goes through the business number`,
    );
  const cash = RE_CASH.exec(words)?.[0];
  if (cash)
    failures.push(
      `cash: the message asks to be paid directly ("${cash}"); the customer pays Handy, not you directly`,
    );
  if (failures.length) return refuse(failures, outcome.guards);
  return { ok: true, channel: choice.channel, window, bubbles: rendered.bubbles, guards: outcome.guards };
}

export interface PersonMessageSent {
  file: CaseFile;
  partyId: string;
  approver: Actor;
  /** Set when the job's handyman wrote it from his app, so the record says whose words they are. */
  sentAs?: 'handyman';
  /** The channel the gate carried it on. */
  channel: ReplyChannel;
  window: WindowState;
  bubbles: RenderedBubble[];
  /** The outbound turn the gate recorded. */
  turnId: string;
  /** The same key the send carried at the gate, which stands in for a run on the conversation's record. */
  sendId: string;
  /** The held item this message is the approved send of: its own approval releases it, so it is not closed as a stale draft. */
  approvedItemId?: string;
}

/**
 * Records a person's message on the conversation once the gate says it went: an outbound turn in
 * their name, and the send. Nothing the desk holds is released by it: a held item is released by
 * the person it names, by name (ruling 247).
 */
export function landPersonMessage(sent: PersonMessageSent, deps: CaseFileDeps = {}): Outcome<Turn> {
  const now = deps.now ?? (() => new Date());
  const last = sent.file.turns[sent.file.turns.length - 1];
  const at = new Date(Math.max(now().getTime(), last ? Date.parse(last.at) + 1 : 0)).toISOString();
  const landed = appendTurn(
    sent.file,
    {
      id: sent.turnId,
      at,
      channel: sent.channel,
      direction: 'outbound',
      partyId: sent.partyId,
      kind: 'text',
      body: sent.bubbles.map((b) => b.text).join('\n'),
      media: [],
      runId: sent.sendId,
      approver: sent.approver,
      ...(sent.sentAs ? { sentAs: sent.sentAs } : {}),
    },
    deps,
  );
  if (!landed.ok) return landed;
  const kept = recordSend(sent.file, {
    runId: sent.sendId,
    approver: sent.approver,
    partyId: sent.partyId,
    channel: sent.channel,
    windowState: sent.window.state,
    templateId: null,
    bubbles: sent.bubbles,
    factIds: [],
    kbIds: [],
    calls: [],
    at: landed.value.at,
    mode: 'live',
    partial: false,
    turnId: landed.value.id,
    measure: measureSend(sent.bubbles),
  });
  if (!kept.ok) return kept;
  // Staff have answered: a draft the AI made for the chat they held is no longer theirs to send.
  closeStaffSuggestions(sent.file, new Date(landed.value.at), undefined, sent.approvedItemId);
  return landed;
}
