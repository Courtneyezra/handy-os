/**
 * The desk's side of THE ONE GATE.
 *
 * A message leaves the system only through the outbound gate of @handy-os/comms (`sendMessage`).
 * The desk never reaches a provider: it hands the gate the words and who stands behind them, and
 * the gate decides everything a send has to pass (the sender registry, the switch, a person in
 * control, the opt-out ledger, the WhatsApp window), carries it, and records the turn and its event.
 *
 * This file is that hand-over as an interface. `sendMessage` takes the database and the business,
 * and this package opens no table, so the adapter from `OutboundGate` to it lives with whoever runs
 * the desk (apps/worker, `createDeskGate`).
 *
 * The gate keeps a send's words and its fixed lines on the outbound turn, and answers a retried
 * send from that record with both. So a turn handed to the desk again, after a worker died between
 * the send and the conversation's save, records the reply that went. `body` and `lines` stay
 * optional on a duplicate below: the desk still records a reply as gone, with its offer as made,
 * when a gate hands back neither.
 *
 * The tests hand the desk a gate that records what it was asked to send (@handy-os/agents/testing).
 */
import { agentActor, type Actor } from '@handy-os/contracts';
import type { FixedLine, ReplyChannel } from '@handy-os/desk';

/** The sender-registry row the desk's own words leave under. */
export const DESK_SENDER = 'agent.desk' as const;

/** Who stands behind the desk's own words: the one agent that registry row names. */
export const DESK_APPROVER: Actor = agentActor('desk');

/** WhatsApp copy is written as short bursts; the gate carries each burst between lone `---` lines and joins them for SMS. */
export const BUBBLE_BREAK = '\n---\n';

/** One of the business's fixed lines the words carry; a call offer says whether it offered a call now. */
export type GateLine = FixedLine & { offer?: { nowOffered: boolean } };

export interface GateMessage {
  sender: typeof DESK_SENDER;
  approver: Actor;
  /** The party the words are for. */
  toPartyId: string;
  /** The channel the reply was written for: where they wrote. */
  channel?: ReplyChannel;
  /** The words, bubbles joined with `BUBBLE_BREAK`. */
  body: string;
  /** The business's fixed lines the words carry (a call offer and its times, the gas line), kept with the send. */
  lines: GateLine[];
  /**
   * The same for the same send however often it is retried: the conversation, the turn or offer it
   * answers and the kind of words. A send the gate has refused is tried again under a fresh key.
   */
  idempotencyKey: string;
  /** The desk run that produced the words. An agent's send is refused without one. */
  runId: string;
  contactRevision?: string;
  preparedThrough: number | string | readonly string[];
  /** The customer's WhatsApp message (the provider's id) this reply answers, for the typing indicator between bubbles. */
  typingFor?: string;
  datePicker?: boolean;
  unansweredSince?: string;
  /** The web form enquiry turn this send acknowledges. */
  answersEnquiry?: string;
  jobId?: string;
  /** An approved template and its variables, in place of free words outside the window (`body` is its filled text). */
  template?: { id: string; variables: Record<string, string> };
}

export type GateResult =
  /**
   * A provider accepted it. `turnId` is the outbound turn the gate recorded; `offer` is the offer to
   * refuse quote reminders when the gate put it at the end of the words.
   */
  | { outcome: 'sent'; turnId: string; channel: ReplyChannel; offer?: GateLine; duplicate?: undefined }
  /** A retry of a send that went: answered from the record, with the words and fixed lines that went. */
  | {
      outcome: 'sent';
      turnId: string;
      channel: ReplyChannel;
      duplicate: true;
      body?: string;
      lines?: GateLine[];
    }
  /** Refused before any provider was asked: why, in the gate's vocabulary (`window_shut`, `opted_out`, `person_in_control`, ...). */
  | { outcome: 'refused'; reason: string; detail: string; duplicate?: true }
  /** No channel carried it. */
  | { outcome: 'failed'; turnId: string; duplicate?: true }
  /** A retry that arrived while the first attempt was still with the provider. */
  | { outcome: 'pending'; turnId: string; duplicate: true }
  /** Acceptance or delivery could not be established; investigate using the same intent. */
  | { outcome: 'unknown'; turnId: string; duplicate?: true };

export interface OutboundGate {
  send(message: GateMessage): Promise<GateResult>;
}

/** Why a send did not go, in one line, or null when it went. */
export function gateRefusal(result: GateResult): string | null {
  if (result.outcome === 'sent') return null;
  if (result.outcome === 'refused') return `${result.reason}: ${result.detail}`;
  if (result.outcome === 'failed') return 'no channel carried it';
  if (result.outcome === 'unknown')
    return 'delivery outcome unknown; the desk must reconcile the original attempt';
  return 'an earlier attempt of the same send is still with the provider';
}
