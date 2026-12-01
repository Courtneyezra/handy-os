/**
 * The stub door: the desk run in process, with nothing real behind it.
 *
 * A customer message goes in at the door as the channel layer would hand one over; the desk answers
 * it; what the desk asked the gate to send is on the record. The models are scripted
 * (`FakeModelClient`: one handler per role), the conversations live in memory, and the gate records
 * the send and carries nothing anywhere. No key is read, no provider is named, no table is opened
 * and nothing is spent: this is what the desk's tests drive, and it is all they drive.
 *
 * It scores nothing about a model. A turn driven here says the pipeline did what its rules say with
 * the reading it was handed, never that a real reading would have been that one.
 */
import { randomUUID } from 'node:crypto';
import { refuseProductionHost } from '@handy-os/contracts';
import {
  MemoryCaseFileStore,
  appendTurn,
  canonical,
  isClosed,
  keepQuestions,
  open,
  type CaseFile,
  type CallReplyKind,
  type ChannelKind,
  type DeskResult,
  type ModelCallRecord,
  type Role,
  type Turn,
  type TurnMedia,
} from '@handy-os/desk';
import { Desk, type DeskDeps, type DeskNotice, type DeskPage } from './desk';
import type { GateMessage, GateResult, OutboundGate } from './gate';
import { FakeModelClient } from './models/clients';
import { COMMUNICATION_SYSTEM } from './router/communication';
import { CALL_REPLY_SYSTEM } from './call-reply';

export { FakeModelClient, FaultModelClient } from './models/clients';

/** A gate that carries nothing: it records what it was asked to send and answers as the real one would. */
export class RecordingGate implements OutboundGate {
  /** Every send the desk asked for, in order, refused ones included. */
  readonly asked: GateMessage[] = [];
  /** The sends that went. */
  readonly sent: GateMessage[] = [];
  /** Set to refuse every send from now on, with this reason (the gate's own vocabulary, e.g. `opted_out`). */
  refuseWith: string | null = null;
  private readonly byKey = new Map<string, { result: GateResult; message: GateMessage }>();

  constructor() {
    refuseProductionHost('the recording gate');
  }

  async send(message: GateMessage): Promise<GateResult> {
    this.asked.push(message);
    // A send retried with the same key is answered from the record and never sent twice, a refusal included.
    const before = this.byKey.get(message.idempotencyKey);
    if (before)
      return before.result.outcome === 'sent'
        ? { ...before.result, duplicate: true, body: before.message.body, lines: before.message.lines }
        : ({ ...before.result, duplicate: true } as GateResult);
    const result: GateResult = this.refuseWith
      ? { outcome: 'refused', reason: this.refuseWith, detail: 'the stub gate was told to refuse' }
      : { outcome: 'sent', turnId: `turn_${randomUUID()}`, channel: message.channel ?? 'whatsapp' };
    this.byKey.set(message.idempotencyKey, { result, message });
    if (result.outcome === 'sent') this.sent.push(message);
    return result;
  }
}

type Handlers = ConstructorParameters<typeof FakeModelClient>[0];
type Role3 = Extract<ModelCallRecord['role'], 'router' | 'specialist' | 'composer'>;

/** The source the opt-out and channel-preference classifier was asked to read, or null for any other call. */
export function classifiedSource(call: { system: string; user: string }): string | null {
  return call.system === COMMUNICATION_SYSTEM
    ? (JSON.parse(call.user) as { currentSource: string }).currentSource
    : null;
}

/** The customer's words the call-reply reader was asked to read (its marked turn), or null for any other call. */
export function callReplySource(call: { system: string; user: string }): string | null {
  if (call.system !== CALL_REPLY_SYSTEM) return null;
  const { thread } = JSON.parse(call.user) as { thread: string };
  const marked = thread.split('\n').find((line) => line.startsWith('>> '));
  return marked ? marked.replace(/^>> customer: /, '') : '';
}

/**
 * A router handler that answers the call-reply reader from a table of the customer's words to the
 * model's reading, and hands every other router call to `otherwise` (the case router's reading by
 * default). Words not in the table read as not an answer.
 */
export function callRepliesRead(
  replies: Record<string, CallReplyKind | { answer: CallReplyKind; time: string }>,
  otherwise: (call: { system: string; user: string; n: number }) => unknown = () => routerReading(),
) {
  return (call: { system: string; user: string; n: number }) => {
    const said = callReplySource(call);
    if (said === null) return otherwise(call);
    const reading = replies[said] ?? 'not_an_answer';
    return typeof reading === 'string' ? { answer: reading, time: '' } : reading;
  };
}

/** A reading the router is scripted to return; anything left out is a plain new quote request to the Scoping lane. */
export function routerReading(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    communication: { kind: 'none', confidence: 1 },
    continuity: 'continue',
    intent: 'quote_request',
    asks: [{ intent: 'quote_request', words: '' }],
    proposedStage: 'scoping',
    party: 'customer',
    exception: null,
    turnKind: 'enquiry',
    ...overrides,
  };
}

/** What the Scoping specialist is scripted to return; anything left out is nothing found. */
export const boundedScope = {
  decision: 'ready_to_draft' as const,
  reasons: ['Scripted evidence supports the requested work'],
  lines: [
    {
      task: 'Repair the requested fixture',
      category: 'plumbing_minor' as const,
      minutesLow: 45,
      minutesHigh: 80,
      confidence: 'medium' as const,
      basis: 'Scripted standard repair with known work',
      assumptions: [] as string[],
    },
  ],
  unknowns: [],
};

export function scopingReading(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    facts: [],
    assessment: boundedScope,
    answeredSubjects: [],
    knowledgeQuestion: null,
    sameAddress: null,
    ...overrides,
  };
}

/** The words the composer is scripted to write. */
export function composerWrites(
  reply: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { reply, factIds: [], kbIds: [], sources: [], ...overrides };
}

export interface StubDoorOptions extends Omit<DeskDeps, 'gate' | 'client' | 'page' | 'notify'> {
  /** The scripted models: one handler per role. A role with no handler fails as a provider would. */
  models?: Handlers;
}

export interface DoorMessage {
  /** The address they wrote from: an E.164 number or an email address. Drama ranges only. */
  from: string;
  text: string;
  channel?: ChannelKind;
  name?: string | null;
  role?: Role;
  media?: TurnMedia[];
  at?: string;
  /** The questions the case router's model read in the message, as the worker keeps and hands them to the desk. */
  questions?: string[];
}

export interface DoorAnswer {
  file: CaseFile;
  turn: Turn;
  result: DeskResult;
  /** What the customer received on this turn, one string per bubble; empty when nothing went. */
  received: string[];
}

export class StubDoor {
  readonly store = new MemoryCaseFileStore();
  readonly gate = new RecordingGate();
  readonly models: FakeModelClient;
  readonly desk: Desk;
  /** Every page and notice the desk raised, in order. */
  readonly pages: DeskPage[] = [];
  readonly notices: DeskNotice[] = [];
  readonly log: string[] = [];
  private readonly people = new Map<string, string>();
  private readonly now: () => Date;

  constructor(opts: StubDoorOptions = {}) {
    refuseProductionHost('the stub door');
    const { models, ...deps } = opts;
    this.now = deps.now ?? (() => new Date());
    this.models = new FakeModelClient(models ?? {});
    this.desk = new Desk({
      ...deps,
      gate: this.gate,
      client: this.models,
      log: (line) => {
        this.log.push(line);
        deps.log?.(line);
      },
      page: async (page) => {
        this.pages.push(page);
      },
      notify: async (notice) => {
        this.notices.push(notice);
      },
    });
  }

  /** How many calls each scripted model has taken. */
  calls(role: Role3): number {
    return this.models.calls.filter((c) => c.role === role).length;
  }

  /** The person an address belongs to: one person per address, minted the first time it writes. */
  personOf(address: string): string {
    const key = canonical(address);
    if (!key) throw new Error(`${address} is neither an E.164 number nor an email address`);
    let id = this.people.get(key);
    if (!id) {
      id = randomUUID();
      this.people.set(key, id);
    }
    return id;
  }

  /** The open conversation of whoever writes from this address, or null. */
  conversationOf(address: string): CaseFile | null {
    return this.store.findOpenFor(this.personOf(address));
  }

  /**
   * A customer message arrives. It lands on the person's open conversation, or opens one, exactly
   * once; the desk answers it; the conversation is put back.
   */
  async message(input: DoorMessage): Promise<DoorAnswer> {
    const channel = input.channel ?? 'whatsapp';
    const key = canonical(input.from);
    if (!key) throw new Error(`${input.from} is neither an E.164 number nor an email address`);
    const personId = this.personOf(input.from);
    const kind: Turn['kind'] = channel === 'form' ? 'form' : input.media?.length ? 'media' : 'text';
    const standing = this.store.findOpenFor(personId);
    const last = standing?.turns.at(-1);
    // Replies can advance beyond a fixed or same-millisecond clock. Only synthetic defaults move;
    // explicit timestamps still exercise the conversation's ordering guard.
    const at =
      input.at ?? new Date(Math.max(this.now().getTime(), last ? Date.parse(last.at) + 1 : 0)).toISOString();
    let file: CaseFile;
    let turn: Turn;
    if (standing && !isClosed(standing.stage)) {
      file = standing;
      const party = file.parties.find((p) => p.personId === personId)!;
      if (!party.channels.some((c) => c.kind === channel))
        party.channels.push({ kind: channel, address: input.from, lastInboundAt: null });
      const added = appendTurn(
        file,
        {
          at,
          channel,
          direction: 'inbound',
          partyId: personId,
          kind,
          body: input.text,
          media: input.media ?? [],
          runId: null,
          approver: null,
        },
        { now: this.now },
      );
      if (!added.ok) throw new Error(`the turn was refused: ${added.reason}`);
      turn = added.value;
    } else {
      const opened = open(
        {
          identity: {
            ok: true,
            personId,
            customerId: null,
            role: input.role ?? 'new_person',
            isNew: true,
            canonical: key,
            propertyId: null,
            landlordId: null,
            name: input.name ?? null,
          },
          channel,
          address: input.from,
          firstTurn: { at, channel, kind, body: input.text, media: input.media ?? [] },
        },
        { now: this.now },
      );
      if (!opened.ok) throw new Error(`the conversation did not open: ${opened.reason}`);
      file = opened.value;
      turn = file.turns[0]!;
    }
    const before = this.gate.sent.length;
    keepQuestions(file, turn.id, input.questions ?? []);
    const result = await this.desk.handleTurn(
      file,
      turn,
      input.questions?.length ? { questions: input.questions } : {},
    );
    this.store.put(file);
    return {
      file,
      turn,
      result,
      received: this.gate.sent.slice(before).flatMap((m) => m.body.split('\n---\n')),
    };
  }

  /** A clock pass over a conversation, as the worker's tick would run one. */
  async tick(file: CaseFile): Promise<DeskResult> {
    const result = await this.desk.clockPass(file);
    this.store.put(file);
    return result;
  }
}

export { AnthropicModelClient } from './models/layer';
export { GatewayModelClient } from './models/gateway';
