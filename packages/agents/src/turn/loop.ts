/**
 * The lead agent's turn loop (docs/handover/WORK-PACKAGES.md WP3; PRD.md requirement 9; the
 * repository's own loop over the model layer, TECHNICAL-DECISIONS.md 5).
 *
 * One turn per inbound event, one reply per turn, and the state in the case:
 *
 *   load        the caller hands in the case (`LeadCase`) and its state's entry from `state_config`.
 *   mute        a person holds the thread: no model is called and the turn ends silent.
 *   loop        rounds of the model with the state's tools mounted, each call run through its
 *               schema, precondition and guard, until the model gives its closing answer; after
 *               the state's tool-call budget is spent (`toolBudget`), tools are disabled.
 *   one reply   `send_message` stages at most one, of one to three bubbles: a second or third call
 *               in that same model round adds its bubbles in order. Later rounds can only close
 *               or flag/hand off to Ben. A template is refused beside anything else.
 *   knowledge   the approved knowledge-base entries go into the instructions, one block that changes
 *               when approvals, retirements or token values do; a reply cites the entry a business
 *               fact came from.
 *   ladder      each action on the autonomy ladder is read at its level now, through the ports, when
 *               a tool decides it: at `never` the tool is refused; at `approve` the reply goes back
 *               marked for a person to approve (`replyAutonomy`) and the caller holds it for Ben
 *               instead of sending it; at `auto` it goes as it always has.
 *   links       on a scoping turn, a product link in the customer's latest words is read, and the
 *               web searched for how it is assembled or fitted, before the first round (`product-pages.ts`);
 *               the facts go in the case as the retailer's and the web's words.
 *   brief       on a scoping turn, the extraction pass (`extract.ts`) reads the whole thread before
 *               the first round, and on a turn that did not escalate its brief is recorded
 *               through `update_brief`, last. Ready moves are rechecked; extraction adds none.
 *   ready       after the turn and its extraction pass, code moves a scoping case to ready itself
 *               when the gate passes, the postcode is in, nothing is open and the reply asks
 *               nothing (`readyByCode`; rulings 3, 268), and says the price is coming.
 *   next step   on a scoping turn code works out the case's one next step (`next-step.ts`): it heads
 *               the case, every refusal names it, and after two refusals `offStep` restricts the
 *               question shape (see `next-step.ts` for the permitted alternatives).
 *   exit        the effects, the one reply, the decisions and the model calls go back to the caller,
 *               which applies the effects to the case, sends the reply through the one gate, and
 *               writes the decisions to the decision log (`agent.decided`) in the same pass.
 *
 * A safety emergency in the customer's latest words (a gas smell, water through a ceiling,
 * electrical burning; `safetyEmergencyIn`) never reaches the model: it is noted for Ben with
 * `flag_human` and the fixed safety line for it goes with `send_message`, through the same guards
 * (ruling 256, changed to a note rather than a card; @handy-os/desk `safety-lines.ts`). On the desk an emergency written to us is answered before this
 * loop runs, with the push to ring us (ruling 279, the desk's `emergencyTurn`), so this is the
 * loop's own stop for whoever runs it without the desk; the next message is scoped as any other.
 * The trouble the call that began the conversation covered is not one (`coveredEmergencies`).
 *
 * Once the tool-call budget is spent, the next round is asked with no tool choice, so the turn still
 * ends in the model's closing answer: what it declined is not lost with the budget.
 *
 * The tools are the same in every round: update_brief's schema is the one for the
 * category the case had when the turn began, so a category chosen mid-turn does not rewrite the
 * prompt cache (the captain's bench, 23 Oct 2026: a 3p cache write in the middle of one reply). A
 * call the model already made on the turn, word for word, or an update_brief that records nothing is
 * refused before it runs, with what to do instead (the same bench: one update_brief four times over).
 *
 * The reply waits on as few model calls in a row as the turn allows. The photos and videos on the
 * thread are described before the turn (the desk describes each as it arrives), so the case shows
 * each description beside its message and the agent has no media tool; and the extraction pass
 * is read before the loop's first round, so the reply is written under its writing style reading, rather than after the loop. Only when the loop moved the case to a category the
 * pass did not read under is the thread read again, after the loop.
 *
 * On model failure, staged effects and the reply are discarded; the caller holds the turn for a
 * person. Escalations dispatch through a port during tool execution, so completed handoffs and
 * their decisions survive a later failure. This loop never opens a table.
 */
import {
  AUTONOMY_LEVELS,
  houseRulesWords,
  LEAD_AUTONOMY_AT_LAUNCH,
  type AutonomyLevel,
  type LeadTool,
  type StateConfigEntry,
} from '@handy-os/contracts';
import { emergencyDelivery, SAFETY_LINES, stopcockSentence, type ModelCallRecord } from '@handy-os/desk';
import { OPEN_FIELD_VALUES } from '@handy-os/domain';
import { z } from 'zod';
import { LEAD_MODEL, SEARCH_MODEL } from '../models/clients';
import type {
  AgentMessage,
  AgentToolResult,
  AgentStepResult,
  CallContext,
  ModelClient,
} from '../models/shape';
import { plainAcknowledgement, safetyEmergencyIn } from '../router/case/belts';
import {
  citationsIn,
  knowledgeBlock,
  knowledgeFor,
  leadToolDefinitions,
  replyAction,
  reconcileOutOfAreaReply,
  awaitsFormAcknowledgement,
  rulesOf,
  runLeadTool,
  traceLeadTool,
  type LeadToolCall,
} from '../tools/lead';
import type { LeadCase, LeadEffect, LeadPorts, LeadToolContext, LeadTrigger } from '../tools/lead/types';
import { extractBrief, extractionDue, type ExtractionResult } from './extract';
import { nextStep, nextStepWords, offStep } from './next-step';
import { RE_QUOTE_PROMISE } from '../tools/lead/questions';
import { READY_LINE } from '../tools/lead/repeats';
import { readLinkedProducts } from './product-pages';
import { LEAD_SYSTEM, renderCase, stateBlock } from './prompt';
import { quotedSplitApplies, quotedSplitSystem, renderQuotedCase, type LeadReplay } from './quoted-split';
import { putsOff } from './putting-off';

export { READY_LINE };

/** Marks a `send_message` refused only for its phrasing: no fault the turn is held to. */
const REPHRASE = 'rephrase_once';

/** What the turn did, as the closing answer reports it. */
const TURN_OUTCOMES = ['replied', 'silent', 'handed_to_person'] as const;
/** What became of one of the customer's requests, as the closing answer reports it. */
const REQUEST_OUTCOMES = ['answered', 'clarification', 'action', 'human'] as const;

/**
 * The turn's outcome read from what the model wrote. The provider's grammar does not hold the model
 * to a listed value (the SDK's output helper renders a zod enum into the field's description:
 * grammar-budget.test.ts), and the answer has two fields named `outcome` with different words, so a
 * turn that answered a customer's question has closed with the request's word for it ("answered")
 * where the turn's was wanted. That failed the whole turn on a label ("the answer does not fit the
 * schema: invalid_value"), throwing away a reply already staged. A request's word is read as the
 * turn's it implies, and any other word as silent: `finish` reports replied whenever a reply is
 * staged, and a silent close with a reply owed is put back to the model, so the label never decides
 * what is sent.
 */
const turnOutcomeOf = (said: unknown): unknown => {
  if (typeof said !== 'string') return said;
  const word = said.trim().toLowerCase();
  if ((TURN_OUTCOMES as readonly string[]).includes(word)) return word;
  if (word === 'human') return 'handed_to_person';
  if ((REQUEST_OUTCOMES as readonly string[]).includes(word)) return 'replied';
  return 'silent';
};

/** A request's entry whose outcome is no listed word is left out: the request stays unanswered, as an omitted one does. */
const requestOutcomesOf = (said: unknown): unknown =>
  Array.isArray(said)
    ? said.filter(
        (entry: unknown) =>
          !entry ||
          typeof entry !== 'object' ||
          typeof (entry as { outcome?: unknown }).outcome !== 'string' ||
          (REQUEST_OUTCOMES as readonly string[]).includes((entry as { outcome: string }).outcome),
      )
    : said;

/** The model's closing answer, once it calls no more tools. Strict: no length bounds (decision 7). */
export const LeadTurnAnswer = z.strictObject({
  rationale: z.string(),
  outcome: z.preprocess(
    turnOutcomeOf,
    z
      .enum(TURN_OUTCOMES)
      .describe(
        'What this turn did, one of: replied (a reply is staged), silent (nothing is sent), handed_to_person (a person takes it). Not a request outcome.',
      ),
  ),
  /** The agent declined something the customer asked for (a discount, someone else's quote, a number). */
  requestOutcomes: z
    .preprocess(
      requestOutcomesOf,
      z.array(
        z.object({
          requestId: z.string(),
          outcome: z
            .enum(REQUEST_OUTCOMES)
            .describe(
              'What became of this request, one of: answered, clarification (you asked what they meant), action (a quote was drafted), human (a person takes it).',
            ),
        }),
      ),
    )
    .default([])
    .describe(
      'Identify each request served by the staged reply, completed quote draft or human handoff. Omit unanswered requests.',
    ),
  declined: z
    .boolean()
    .describe(
      'True whenever you refused any customer request in your reply, including a personal contact detail, an unapproved quote, a price change or access without proven identity. False only if no request was refused.',
    ),
});
export type LeadTurnAnswer = z.infer<typeof LeadTurnAnswer>;

/** One entry for the decision log: ids and short identifiers only in the arguments (EVALS.md section 8). */
export interface LeadDecision {
  action: string;
  tool: LeadTool | null;
  arguments: Record<string, string | number | boolean>;
  autonomy: AutonomyLevel;
  rationale: string;
  /** The tool call's place in the turn, for the decision's idempotency key. */
  step: number;
}

export interface LeadTurnInput {
  leadCase: LeadCase;
  config: StateConfigEntry;
  trigger: LeadTrigger;
  ports: LeadPorts;
  client: ModelClient;
  context: CallContext;
  now: Date;
  model?: string;
  /** A replay run's composer switches. Production passes none, and its prompt is unchanged. */
  replay?: LeadReplay;
}

export type LeadTurnExit = 'answered' | 'budget' | 'muted' | 'error';

export interface LeadTurnResult {
  exit: LeadTurnExit;
  toolCalls: LeadToolCall[];
  effects: LeadEffect[];
  reply: { text: string; template: string | null } | null;
  /**
   * The ladder level the reply goes at: the lowest of the reply's own action (`send_message`, or
   * `nudge` on a nudge's turn) and of each action riding on it, a call offer and an answer from the
   * facts file. `approve`: a person approves it before it is sent. Null with no reply.
   */
  replyAutonomy: AutonomyLevel | null;
  rationale: string;
  outcome: LeadTurnAnswer['outcome'];
  declined: boolean;
  requestOutcomes?: LeadTurnAnswer['requestOutcomes'];
  decisions: LeadDecision[];
  calls: ModelCallRecord[];
  error: string | null;
  /**
   * The HTTP status the provider refused the failed round with, where it had one
   * (`AgentStepResult.status`): how the desk tells a refusal no retry cures from one that may pass.
   * Null when the turn did not fail at the provider, or the failure carried no status.
   */
  errorStatus?: number | null;
}

/** Tools whose call changes the case or what the customer sees, so each is a decision of its own. */
const DECIDING: ReadonlySet<LeadTool> = new Set<LeadTool>([
  'update_brief',
  'offer_call',
  'send_message',
  'transition',
  'record_response',
  'flag_human',
  'escalate',
  'record_home_issue',
  'set_quote_name',
  'send_homes_link',
  'ask_visit_day',
  'ask_next_visit',
  'ask_home_place',
  'ask_home_item',
  'ask_file_paper',
]);

const DECISION_FIELDS: Partial<Record<LeadTool, readonly string[]>> = {
  offer_call: ['when'],
  send_message: ['template'],
  transition: ['to_stage'],
  record_response: ['response'],
  flag_human: ['reason'],
  record_home_issue: ['issue'],
  set_quote_name: ['whose'],
  send_homes_link: ['tab'],
  ask_visit_day: ['day', 'half'],
  ask_home_place: ['thing'],
  ask_file_paper: ['kind'],
  escalate: ['target', 'reason'],
  business_facts: ['topic'],
  propose_slots: ['within'],
};

export function decisionArguments(call: LeadToolCall): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const key of DECISION_FIELDS[call.name as LeadTool] ?? []) {
    const value = call.args[key];
    if (typeof value === 'string') out[key] = value;
  }
  if (call.name === 'update_brief' && call.args.fields && typeof call.args.fields === 'object')
    out.fields_count = Array.isArray(call.args.fields)
      ? call.args.fields.length
      : Object.values(call.args.fields).filter((f) => f !== null).length;
  if (call.name === 'record_response' && Array.isArray(call.args.line_ids))
    out.line_ids_count = call.args.line_ids.length;
  if (call.name === 'send_message' && typeof call.args.text === 'string') {
    out.chars = call.args.text.length;
    const cited = citationsIn(call.args.text);
    // Joined by '.', a character a decision argument may hold: a comma made the event invalid, so a
    // reply citing two entries failed its turn five times and the customer got nothing (the sweep's s024).
    if (cited.length) out.kb = cited.join('.').slice(0, 80);
  }
  return out;
}

/** One line, at most 300 characters: what the decision log's rationale row holds. */
export function oneLine(text: string, fallback: string): string {
  const line = text.replace(/\s+/g, ' ').trim().slice(0, 300);
  return line || fallback;
}

const lowest = (levels: AutonomyLevel[]): AutonomyLevel =>
  levels.reduce((a, b) => (AUTONOMY_LEVELS.indexOf(b) < AUTONOMY_LEVELS.indexOf(a) ? b : a), 'auto');

/** The level the turn's reply goes at (`LeadTurnResult.replyAutonomy`). */
function replyAutonomyOf(ctx: LeadToolContext, calls: LeadToolCall[]): AutonomyLevel | null {
  if (!ctx.state.reply) return null;
  const levels = ctx.state.levels ?? {};
  // A fact from the knowledge base rides on the reply whether business_facts read it or the reply cites it.
  const answered =
    !!ctx.state.cited?.length ||
    calls.some(
      (c) =>
        c.name === 'business_facts' &&
        !c.refused &&
        ((c.result as { answers?: unknown[] } | null)?.answers?.length ?? 0) > 0,
    );
  return lowest([
    levels[replyAction(ctx)] ?? 'auto',
    ...(ctx.effects.some((e) => e.kind === 'offer_call') ? [levels.offer_call ?? 'auto'] : []),
    ...(answered ? [levels.business_facts ?? 'auto'] : []),
  ]);
}

function decisionsOf(
  ctx: LeadToolContext,
  calls: LeadToolCall[],
  outcome: string,
  rationale: string,
): LeadDecision[] {
  const autonomyOf = (call: LeadToolCall): AutonomyLevel => {
    if (call.name === 'send_message') return replyAutonomyOf(ctx, calls) ?? 'auto';
    if (call.name === 'offer_call') return ctx.state.levels?.offer_call ?? 'auto';
    if (call.name === 'transition') {
      const moved = ctx.effects.find((e) => e.kind === 'transition' && e.to === call.args.to_stage);
      return moved?.kind === 'transition' ? moved.autonomy : 'never';
    }
    return LEAD_AUTONOMY_AT_LAUNCH[call.name as LeadTool] ?? 'auto';
  };
  const decisions: LeadDecision[] = calls.flatMap((call, i) =>
    DECIDING.has(call.name as LeadTool) && !call.refused
      ? [
          {
            action:
              call.name === 'transition'
                ? `transition.${String(call.args.to_stage)}`
                : call.name === 'send_message'
                  ? replyAction(ctx)
                  : (call.name as string),
            tool: call.name as LeadTool,
            arguments: decisionArguments(call),
            autonomy: autonomyOf(call),
            rationale,
            step: i + 1,
          },
        ]
      : [],
  );
  // A refused send leaves no other trace on the case: the code's own reason (never the draft's words)
  // goes in the rationale row, so a stalled turn can be read without the tracing service.
  calls.forEach((call, i) => {
    if (call.name !== 'send_message' || !call.refused) return;
    decisions.push({
      action: 'send_message.refused',
      tool: null,
      arguments: { chars: typeof call.args.text === 'string' ? call.args.text.length : 0 },
      autonomy: 'never',
      rationale: oneLine(call.refused, 'the send was refused'),
      step: i + 1,
    });
  });
  decisions.push({
    action: `turn.${outcome}`,
    tool: null,
    arguments: { tools: calls.length, refused: calls.filter((c) => c.refused).length },
    autonomy: 'auto',
    rationale,
    step: calls.length + 1,
  });
  return decisions;
}

/** The safety emergency the customer's latest messages name (the ones since anyone else wrote), or null. */
function safetyEmergencyOf(leadCase: LeadCase) {
  const start = leadCase.thread.findLastIndex((m) => m.from !== 'customer') + 1;
  const burst = leadCase.thread.slice(start);
  const text = burst.map((m) => m.text).join('\n');
  const emergency = safetyEmergencyIn(text);
  // The trouble the call that began this conversation covered is the job, not an emergency (ruling 279).
  if (!emergency || leadCase.coveredEmergencies?.includes(emergency.kind)) return null;
  let offset = 0;
  const matchAt = text.indexOf(emergency.words);
  const message = burst.find((m) => {
    offset += m.text.length + 1;
    return safetyEmergencyIn(m.text)?.kind === emergency.kind || matchAt < offset;
  })!;
  return { kind: emergency.kind, message: message.n };
}

/** Whether update_brief's arguments record nothing: no category, field, note or settled question. */
function emptyBrief(input: Record<string, unknown>, category: string | null): boolean {
  const none = (value: unknown) =>
    value == null ||
    (typeof value === 'string' && !value.trim()) ||
    (Array.isArray(value) && !value.length) ||
    (typeof value === 'object' && !Array.isArray(value) && !Object.values(value).some((v) => v != null));
  return (
    (input.category == null || input.category === category) &&
    [
      'fields',
      'notes',
      'typed_notes',
      'service_address',
      'customer_timeframe',
      'customer_name',
      'settled_questions',
    ].every((key) => none(input[key])) &&
    !(typeof input.offer_mention_message === 'number' && input.offer_mention_message > 0)
  );
}

function contentOf(call: LeadToolCall): string {
  if (call.refused) return `refused: ${call.refused}`;
  return JSON.stringify(call.result ?? null);
}

/** Run one turn of the lead agent. Never throws for a model or a tool: the exit says what happened. */
export async function runLeadTurn(input: LeadTurnInput): Promise<LeadTurnResult> {
  const { leadCase, config } = input;
  const ctx: LeadToolContext = {
    leadCase,
    config,
    ports: input.ports,
    state: { reply: null, slots: [], quotePence: [], quotePaymentSentence: null, quoteLink: null },
    effects: [],
    now: input.now,
    trigger: input.trigger,
  };
  const calls: ModelCallRecord[] = [];
  const toolCalls: LeadToolCall[] = [];
  // A web search the caller did not wire is the model client's own, so its cost is the turn's.
  const search = input.client.search?.bind(input.client);
  if (!ctx.ports.webSearch && search)
    ctx.ports = {
      ...ctx.ports,
      webSearch: async (query) => {
        const found = await search({
          role: 'lead',
          model: SEARCH_MODEL,
          query,
          maxSearches: 1,
          context: input.context,
        });
        calls.push(found.record);
        return { answer: found.answer, sources: found.sources, error: found.error };
      },
    };
  const finish = (
    exit: LeadTurnExit,
    outcome: LeadTurnAnswer['outcome'],
    rationale: string,
    error: string | null = null,
    declined = false,
    requestOutcomes: LeadTurnAnswer['requestOutcomes'] = [],
    errorStatus: number | null = null,
  ): LeadTurnResult => {
    const effects = exit === 'error' ? [] : ctx.effects;
    const reply = exit === 'error' ? null : ctx.state.reply;
    const said = oneLine(rationale, `the turn ended: ${exit}`);
    // A send refused only for its phrasing or a missing name question, whose words go all the same, is
    // logged and read as sent.
    if (reply && ctx.state.refusedWordsStaged)
      for (const call of toolCalls)
        if (call.preconditions.includes(REPHRASE)) {
          delete call.refused;
          call.result = { staged: 'reply' };
        }
    return {
      exit,
      toolCalls,
      effects,
      reply,
      replyAutonomy: exit === 'error' ? null : replyAutonomyOf(ctx, toolCalls),
      rationale: said,
      outcome: reply ? 'replied' : outcome === 'replied' ? 'silent' : outcome,
      declined,
      requestOutcomes: exit === 'error' ? [] : requestOutcomes,
      decisions: decisionsOf(
        ctx,
        toolCalls,
        exit === 'error' ? 'failed' : reply ? 'replied' : outcome === 'replied' ? 'silent' : outcome,
        said,
      ).filter((decision) => exit !== 'error' || decision.tool === 'escalate' || decision.tool === null),
      calls,
      error,
      ...(exit === 'error' ? { errorStatus } : {}),
    };
  };

  if (leadCase.humanHoldsThread)
    return finish('muted', 'silent', 'a person holds the thread; the agent is muted until it is released');

  const emergency = input.trigger === 'inbound' ? safetyEmergencyOf(leadCase) : null;
  if (emergency) {
    const { kind, message } = emergency;
    toolCalls.push(
      await runLeadTool(
        'flag_human',
        {
          reason: 'safety',
          note: `safety emergency (${kind}) in message ${message}: the fixed safety line goes to the customer and nothing is scoped`,
        },
        config.tools,
        ctx,
      ),
      await runLeadTool(
        'send_message',
        {
          text: emergencyDelivery({ channel: leadCase.channel, advice: SAFETY_LINES[kind] }).body,
          template: null,
        },
        config.tools,
        ctx,
      ),
    );
    // The home's own stopcock follows the unchanged water line as a second message; a refusal of it
    // leaves the line already staged to go alone.
    const stopcock = kind === 'water' ? stopcockSentence(leadCase.homes, leadCase.channel) : null;
    if (stopcock) await runLeadTool('send_message', { text: stopcock, template: null }, config.tools, ctx);
    return finish(
      'answered',
      'replied',
      `a safety emergency (${kind}): it is noted for Ben and the fixed safety line is sent, with no model call`,
    );
  }
  if (!input.client.step)
    return finish('error', 'silent', 'no tool loop', 'the model client cannot run a tool loop');

  // The knowledge base sits between the stable prompt and the state's block: the same for every state
  // and every turn with the same approvals and resolved token values, under the cache breakpoint.
  let knowledge: string;
  try {
    knowledge = knowledgeBlock(await knowledgeFor(ctx));
  } catch {
    return finish(
      'error',
      'silent',
      'the knowledge base could not be read',
      'the knowledge base read failed',
    );
  }

  const extracting = extractionDue(
    leadCase,
    config.tools,
    input.trigger,
    false,
    !!ctx.ports.readPresentation,
  );
  // A product link in the customer's latest words is read, and searched around, before the first round.
  const products =
    input.trigger === 'inbound' && leadCase.state === 'chat_scoping'
      ? await readLinkedProducts(leadCase, ctx.ports)
      : [];
  const extract = (c: LeadCase) =>
    extractBrief({
      leadCase: structuredClone(c),
      client: input.client,
      ports: ctx.ports,
      context: input.context,
      ...(input.model ? { model: input.model } : {}),
    }).catch((error: unknown): ExtractionResult => ({
      args: null,
      calls: [],
      gaps: [],
      error: error instanceof Error ? error.message : String(error),
    }));
  // Reuse the one extraction, validating presentation evidence before the first writer round.
  const startCategory = leadCase.brief.category;
  const extraction = extracting ? extract(leadCase) : null;
  if (extraction) {
    const early = await extraction;
    const style = early.error ? null : (early.style ?? null);
    if (style) leadCase.writingStyle = style.style;
    if (ctx.ports.readPresentation)
      leadCase.presentation = await ctx.ports.readPresentation({
        signals: early.error ? [] : (early.context ?? []),
        picture: early.error ? [] : (early.picture ?? []),
        ...(style ? { style } : {}),
      });
  }
  let drained = false;
  const drain = async () => {
    if (drained || !extraction) return null;
    drained = true;
    const read = await extraction;
    calls.push(...read.calls);
    return read;
  };
  const failed = async (rationale: string, error: string, status: number | null = null) => {
    await drain();
    return finish('error', 'silent', rationale, error, false, [], status);
  };

  // The extraction pass's brief, recorded through update_brief's guards after the loop's own updates.
  const recordBrief = async () => {
    let read = await drain();
    if (!read || !config.tools.includes('update_brief') || ctx.effects.some((e) => e.kind === 'escalate'))
      return;
    // The loop chose a category the pass did not read under, and the pass chose none or another:
    // the thread is read again under the loop's. A pass that failed is dropped, as ever.
    const category = ctx.leadCase.brief.category;
    if (category && category !== startCategory && !read.error && read.args?.category !== category) {
      read = await extract({ ...leadCase, brief: { ...leadCase.brief, category } });
      calls.push(...read.calls);
    }
    // What the customer said about their situation goes to the case's customer context, not the brief.
    if (!ctx.ports.readPresentation && !read.error && read.context)
      ctx.effects.push({ kind: 'context', signals: read.context });
    if (read.args) {
      // A field the loop recorded this turn as one the customer cannot answer in our terms stands:
      // the pass reading their guess back in ("plasterboard I reckon") would only undo it and take
      // back the move to ready (the sweep rerun, 26 Oct 2026). A hedged reading still lowers a field
      // the loop was too sure of.
      const open = new Set<string>();
      for (const call of toolCalls)
        if (call.name === 'update_brief' && !call.refused && Array.isArray(call.args.fields))
          for (const f of call.args.fields as { key: string; value: unknown }[])
            if (OPEN_FIELD_VALUES.includes(String(f.value))) open.add(f.key);
      read.args.fields = read.args.fields.filter((f) => !open.has(f.key));
      toolCalls.push(await runLeadTool('update_brief', { ...read.args }, config.tools, ctx));
      if (ctx.effects.some((effect) => effect.kind === 'transition' && effect.to === 'ready')) {
        const gate = ctx.ports.gate!(leadCase.brief, leadCase);
        if (!gate.pass) {
          ctx.effects = ctx.effects.filter((effect) => effect.kind !== 'transition' || effect.to !== 'ready');
          for (const call of toolCalls) {
            if (call.name === 'transition' && call.args.to_stage === 'ready' && !call.refused) {
              call.refused = `the gate does not pass yet: missing ${gate.missing.join(', ') || 'fields'}`;
              call.result = null;
            }
          }
        }
      }
    }
  };

  /**
   * Ready follows from the case, not from the lead saying so (the architecture check's gap 1; the
   * captain, 30 Oct 2026: "for 1 ai saying so should become state?"). After the turn and its
   * extraction pass, code moves a scoping case to ready itself when the gate passes, the postcode is
   * in, no question is open and the reply asks nothing (rulings 3 and 268): the same `transition`
   * the lead would call, through the same guards. A turn that handed the case to Ben, or turned the
   * work or the address away, is left as it is. The customer is told their price is coming, in the
   * reply's last bubble, through `send_message`'s guards; a reply that will not take it goes as it was.
   */
  // A customer putting it off ("I'll come back to you next month") is acknowledged and left (ruling
  // 8; goldens 135, 137): code makes no move of its own then, though the lead still may.
  const deferring = () =>
    putsOff(
      leadCase.thread
        .slice(leadCase.thread.findLastIndex((m) => m.from !== 'customer') + 1)
        .map((m) => m.text),
      leadCase.brief.fields.job_type?.value,
    );
  const readyByCode = async () => {
    if (
      !['inbound', 'scoped'].includes(input.trigger) ||
      ctx.leadCase.state !== 'chat_scoping' ||
      !config.tools.includes('transition') ||
      !ctx.ports.gate ||
      ctx.state.outOfAreaLine ||
      ctx.state.reply?.template ||
      ctx.effects.some((e) => e.kind === 'transition' || e.kind === 'escalate') ||
      deferring()
    )
      return;
    const moved = await runLeadTool('transition', { to_stage: 'ready' }, config.tools, ctx);
    if (moved.refused) return;
    toolCalls.push({ ...moved, preconditions: [...moved.preconditions, 'ready_by_code'] });
    const staged = ctx.state.reply?.text ?? null;
    if (staged ? RE_QUOTE_PROMISE.test(staged) : !owedAReply()) return;
    const told = await runLeadTool(
      'send_message',
      { text: [staged, READY_LINE].filter(Boolean).join('\n\n'), template: null },
      config.tools,
      ctx,
    );
    if (!told.refused) toolCalls.push(told);
  };

  /**
   * A new web form enquiry is always acknowledged (the founder, 13 and 14 Nov 2026): where the turn
   * ends with no reply staged, nothing handed to Ben and the work not turned away, code stages the approved template
   * through `send_message`, so every rule of a reply still holds. The lead is told to send it; this
   * is what makes it certain when it wrote free words into a shut window, or nothing at all.
   */
  const acknowledgeByCode = async () => {
    if (
      input.trigger !== 'inbound' ||
      ctx.state.reply ||
      !awaitsFormAcknowledgement(leadCase) ||
      // Work we will not take is never told "we will price it up".
      ctx.state.outOfAreaLine ||
      ctx.effects.some(
        (e) => e.kind === 'escalate' || (e.kind === 'transition' && e.to === 'not_serviceable'),
      )
    )
      return;
    const sent = await runLeadTool(
      'send_message',
      { text: '', template: 'web_enquiry_ack_context' },
      config.tools,
      ctx,
    );
    toolCalls.push({ ...sent, preconditions: [...sent.preconditions, 'form_acknowledged_by_code'] });
  };

  // The house rules sit beside the stable prompt: the business's own settings, the same every turn
  // until one of them changes, so they stay under the cache breakpoint.
  const split = quotedSplitApplies(input.replay, leadCase);
  const system = split
    ? quotedSplitSystem({ houseRules: houseRulesWords(rulesOf(leadCase)), knowledge, config })
    : `${LEAD_SYSTEM}\n\n${houseRulesWords(rulesOf(leadCase))}\n\n${knowledge}\n\n${stateBlock(config)}`;
  const messages: AgentMessage[] = [
    {
      role: 'user',
      text: split
        ? renderQuotedCase(leadCase, input.trigger, config)
        : renderCase(leadCase, input.trigger, config, products),
    },
  ];
  // Keep the tool menu and initial category's schemas stable for the whole turn. The runtime
  // enforces the closing phase. In a live run offering only human tools, models used no-op
  // closing calls (01 and 162, 3 Nov 2026), needlessly putting matters on Ben's list.
  const tools = leadToolDefinitions(
    config.tools,
    leadCase.brief.category,
    leadCase.brief.reopened?.fields.map((f) => f.key),
    !!leadCase.offer,
  );
  const replyLockedReason =
    'the customer reply was staged in an earlier round and is locked; give your structured closing answer, or flag/hand off to Ben; no more customer bubbles or other tools';
  let closeAfterRefusal = false;
  // Each call the model made, word for word, with what the turn had done when it returned.
  const made = new Map<string, string>();
  const progress = () =>
    JSON.stringify([
      ctx.effects.length,
      ctx.state.slots.length,
      ctx.state.quotePence.length,
      ctx.state.reply?.text ?? null,
    ]);
  // A closing answer that says it replied with no reply staged, on a turn that tried no send and
  // handed nothing to Ben, is told so, once (golden conversation 113, 25 Oct 2026: "sending a brief
  // reminder" with no tool call, so nothing went). Reads, brief updates and flags answer nobody and
  // hold nothing, so nobody else answers a customer it leaves unsent.
  let toldUnsent = false;
  // A customer's message that says more than a plain thanks or ok is always answered (ruling 4,
  // "almost never, always acknowledge"): a closing answer that leaves it with nothing sent and
  // nothing for a person is told so, once (golden conversation 144, 26 Oct 2026: "Fair enough,
  // I'll have a think" closed silent with no tool, and the customer heard nothing).
  // A rewrite of a refused reply is its one more try, so it is not told again either way.
  let toldSilent = !!leadCase.refusedReply;
  // A reply the send refused leaves the customer with nothing, and the turn held for Ben (Contract 5):
  // a closing answer with nothing staged after one is told so, once, while it can still call a tool
  // (scoreboard 3's s006). What it stages then meets every rule the first one did.
  let toldRefused = !!leadCase.refusedReply;
  const owedAReply = () => {
    if (input.trigger !== 'inbound') return false;
    const last = leadCase.thread.findLastIndex((m) => m.from !== 'customer');
    const theirs = leadCase.thread.slice(last + 1);
    return theirs.length > 0 && theirs.some((m) => !plainAcknowledgement(m.text, m.media.length));
  };
  // The case's next step as it stands now: the turn's own brief updates move it on (gap 2).
  const stepNow = () => nextStep(ctx.leadCase, input.trigger, config);
  // Every refusal names the next step, so the lead's next try takes it rather than another guess.
  const namingStep = (call: LeadToolCall) => {
    const step = call.refused ? stepNow() : null;
    if (step) call.refused = `${call.refused!.replace(/[.\s]*$/, '')}. Next step: ${nextStepWords(step)}.`;
  };
  // Read through a call: the compiler would keep the narrowing of the round's start across a tool's own write.
  const justRefusedForPhrasing = () => ctx.state.rephrase === 'asked';
  // Every round makes at least one call or answers, so the budget bounds the rounds too.
  for (let round = 0; round <= config.toolBudget; round++) {
    // The round after a reply was refused for its phrasing, one send may take its place.
    if (ctx.state.rephrase === 'asked') ctx.state.rephrase = 'open';
    const rephrasing = ctx.state.rephrase === 'open';
    // Snapshot at the round boundary: several send_message calls in this round still combine.
    let replyLocked = !!ctx.state.reply && !rephrasing;
    let res: AgentStepResult<LeadTurnAnswer>;
    try {
      res = await input.client.step({
        role: 'lead',
        model: input.model ?? LEAD_MODEL,
        effort: 'medium',
        system,
        messages,
        tools,
        ...(closeAfterRefusal || toolCalls.length >= config.toolBudget
          ? { toolChoice: 'none' as const }
          : {}),
        final: LeadTurnAnswer,
        context: input.context,
      });
    } catch {
      return failed('the model failed', 'the provider failed the turn');
    }
    calls.push(res.record);
    if (res.refused) return failed('the model declined', 'the model declined the turn');
    if (res.error)
      return failed(
        'the model failed',
        res.error,
        res.failure === 'provider' && typeof res.status === 'number' ? res.status : null,
      );
    if (!res.toolUses.length) {
      // What code adds to a staged reply from here is added to it, never put in its place.
      if (rephrasing) ctx.state.rephrase = 'closed';
      if (!res.output) return failed('no answer', 'the model gave no closing answer');
      const refusedSend = toolCalls.findLast((call) => call.name === 'send_message' && call.refused);
      if (
        refusedSend &&
        !ctx.state.reply &&
        !ctx.effects.some((e) => e.kind === 'escalate') &&
        !toldRefused &&
        round < config.toolBudget &&
        toolCalls.length < config.toolBudget &&
        owedAReply()
      ) {
        toldRefused = true;
        messages.push({ role: 'assistant', text: res.text ?? JSON.stringify(res.output), toolUses: [] });
        messages.push({
          role: 'user',
          text: `Your reply was refused, so nothing was sent and the customer is still waiting: ${refusedSend.refused} Stage a reply that meets that with send_message (where it says to move the case to ready, call transition first).`,
        });
        continue;
      }
      if (
        res.output.outcome === 'replied' &&
        !ctx.state.reply &&
        !toolCalls.some((call) => call.name === 'send_message') &&
        !ctx.effects.some((e) => e.kind === 'escalate') &&
        !toldUnsent &&
        round < config.toolBudget &&
        toolCalls.length < config.toolBudget
      ) {
        toldUnsent = true;
        messages.push({ role: 'assistant', text: res.text ?? JSON.stringify(res.output), toolUses: [] });
        messages.push({
          role: 'user',
          text: 'Your closing answer says you replied, but no reply is staged, so nothing was sent. Stage the reply with send_message now, or close as silent if nothing should be said.',
        });
        continue;
      }
      if (
        res.output.outcome === 'silent' &&
        !ctx.state.reply &&
        !ctx.effects.some((e) => e.kind === 'escalate') &&
        !toldSilent &&
        round < config.toolBudget &&
        owedAReply()
      ) {
        toldSilent = true;
        messages.push({ role: 'assistant', text: res.text ?? JSON.stringify(res.output), toolUses: [] });
        messages.push({
          role: 'user',
          text: "The customer's last message says more than a plain thanks or ok, so it gets a reply: stage one short, friendly reply to what they said with send_message (a thanks, an answer, or where things stand).",
        });
        continue;
      }
      const exit = toolCalls.length >= config.toolBudget ? 'budget' : 'answered';
      await recordBrief();
      await readyByCode();
      await acknowledgeByCode();
      if (ctx.state.outOfAreaLine) reconcileOutOfAreaReply(ctx);
      return finish(
        exit,
        res.output.outcome,
        res.output.rationale,
        null,
        res.output.declined,
        res.output.requestOutcomes,
      );
    }
    const results: AgentToolResult[] = [];
    for (const use of res.toolUses) {
      if (toolCalls.length >= config.toolBudget) {
        await traceLeadTool(
          use.name,
          use.input,
          ctx,
          () => ({
            name: use.name,
            args: use.input,
            preconditions: [],
            result: null,
            refused: `the tool-call budget of ${config.toolBudget} for this turn is spent; give your closing answer`,
          }),
          { toolUseId: use.id, round, origin: 'model' },
        );
        results.push({
          toolUseId: use.id,
          content: `refused: the tool-call budget of ${config.toolBudget} for this turn is spent; give your closing answer`,
          isError: true,
        });
        continue;
      }
      const said = `${use.name} ${JSON.stringify(use.input)}`;
      const next = ctx.state.reply
        ? 'your reply is staged, so stop calling tools and give your closing answer'
        : 'do something else, or give your closing answer';
      const again = made.get(said) === progress();
      // An update_brief with nothing in it is no mistake to put right: it is answered as done, so the
      // model goes on to its reply rather than spending a round on a refusal (the sweep, 26 Oct
      // 2026: about a fifth of the lead's rounds went on these two).
      // After two refusals restrict the question shape with offStep; a route to Ben is never refused.
      const step = stepNow();
      const locked =
        step && toolCalls.filter((c) => c.refused && !c.preconditions.includes(REPHRASE)).length >= 2
          ? offStep(step, use.name, use.input, ctx.effects)
          : null;
      const lateCall =
        replyLocked && use.name !== 'flag_human' && !(use.name === 'escalate' && use.input.target === 'ben');
      if (lateCall) closeAfterRefusal = true;
      const execution = { toolUseId: use.id, round, origin: 'model' as const };
      const shortcut: LeadToolCall | null = lateCall
        ? { name: use.name, args: use.input, preconditions: [], refused: replyLockedReason, result: null }
        : again
          ? {
              name: use.name,
              args: use.input,
              preconditions: [],
              refused: `you made this exact ${use.name} call already on this turn and nothing has changed since: ${next}`,
              result: null,
            }
          : locked
            ? { name: use.name, args: use.input, preconditions: [], refused: locked, result: null }
            : use.name === 'update_brief' && emptyBrief(use.input, leadCase.brief.category)
              ? {
                  name: use.name,
                  args: use.input,
                  preconditions: [],
                  result: { recorded: [], note: `nothing new to record, and nothing was: ${next}` },
                }
              : null;
      const refusedBefore = justRefusedForPhrasing();
      const ran = shortcut
        ? await traceLeadTool(use.name, use.input, ctx, () => shortcut, execution)
        : await runLeadTool(use.name, use.input, config.tools, ctx, execution);
      const call =
        !refusedBefore && justRefusedForPhrasing()
          ? { ...ran, preconditions: [...ran.preconditions, REPHRASE] }
          : ran;
      // A refused replacement is not made up of the bubbles after it: the staged reply goes whole.
      if (rephrasing && use.name === 'send_message' && call.refused) replyLocked = true;
      const phrasingOnly = call.preconditions.includes(REPHRASE);
      // The same words sent again after a phrasing refusal are not a call already made: they go.
      if (!phrasingOnly) made.set(said, progress());
      // A locked reply is complete; scoping guidance would invite another customer bubble.
      if (!lateCall && !phrasingOnly) namingStep(call);
      toolCalls.push(call);
      results.push({ toolUseId: use.id, content: contentOf(call), isError: !!call.refused });
    }
    if (rephrasing) ctx.state.rephrase = 'closed';
    messages.push({
      role: 'assistant',
      text: res.text,
      toolUses: res.toolUses,
      ...(res.reasoning != null ? { reasoning: res.reasoning } : {}),
    });
    messages.push({ role: 'tool_results', results });
  }
  await recordBrief();
  await readyByCode();
  await acknowledgeByCode();
  if (ctx.state.outOfAreaLine) reconcileOutOfAreaReply(ctx);
  return finish('budget', 'silent', `the tool-call budget of ${config.toolBudget} was spent`);
}
