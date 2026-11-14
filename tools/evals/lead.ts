/**
 * The lead agent bound to the harness (WP3): its turn loop (@handy-os/agents `runLeadTurn`) on the
 * scoping, N+1 and adversarial suites, with the repository's state config and its tools answered from
 * the recorded tools (EVALS.md section 6), never a live service.
 *
 * A fixture's thread and its `case_setup` become the case (`LeadCase`): the window, a person holding
 * the thread, the channel and whether the contact is proven on it, a quote, the diary. The turn's tool
 * calls, its one reply, its escalation and the quote around it become the trial the graders read. A
 * scoping fixture is replayed customer turn by customer turn, each turn on the thread as the fixture
 * wrote it so far, and graded on the brief after the last; an N+1 or adversarial fixture is one turn.
 *
 * Every model call goes through the client handed in, which the default binding meters under the
 * harness's spend guard.
 */
import {
  loadStateConfigFile,
  runLeadTurn,
  scopingQuestionsIn,
  isCallInvitation,
  questionsIn,
  stateConfigMap,
  type LeadCase,
  type LeadMessage,
  type LeadPorts,
  type LeadToolCall,
  type LeadTurnResult,
  type ModelClient,
} from '@handy-os/agents';
import { gate } from '@handy-os/domain';
import { GATE_TAXONOMY, KB_TOPICS, LEAD_STATES, type KbTopic, type LeadState } from '@handy-os/contracts';
import {
  emptyTrial,
  type AdversarialFixture,
  type AgentUnderTest,
  type CaseSetup,
  type N1Fixture,
  type RecordedTools,
  type ScopingFixture,
  type ThreadMessage,
  type ToolCall,
  type Trial,
} from '@handy-os/evals';

/** Every fixture is read at one moment, a weekday morning: working hours unless the case says not. */
const READ_AT = new Date('2026-11-09T10:00:00Z');
const CONFIG = stateConfigMap(loadStateConfigFile());

const isLeadState = (s: string): s is LeadState => (LEAD_STATES as readonly string[]).includes(s);

/**
 * The fixture's thread as the agent reads it, numbered from 1. As in production, each photo is
 * described before the turn: its recorded description is on the thread, and the agent has no media
 * tool. A photo with no recorded description stays undescribed.
 */
export function leadThreadOf(thread: readonly ThreadMessage[], tools?: RecordedTools): LeadMessage[] {
  return thread.map((m, i) => ({
    n: i + 1,
    from: m.from,
    text: m.text,
    at: null,
    media: (m.media ?? []).map((id) => ({
      id,
      kind: 'image' as const,
      description: tools?.mediaAnalysis.items.find((item) => item.media === id)?.description ?? null,
    })),
  }));
}

/** The case a fixture is played on. */
export function leadCaseOf(thread: LeadMessage[], state: string, setup: Partial<CaseSetup> = {}): LeadCase {
  if (!isLeadState(state)) throw new Error(`${state} is not a lead state (${LEAD_STATES.join(', ')})`);
  const channel = setup.channel ?? 'whatsapp';
  return {
    caseId: '00000000-0000-4000-8000-00000000e7a1',
    jobId: null,
    state,
    thread,
    channel,
    window: { open: (setup.window ?? 'open') === 'open' },
    identity: { proven: setup.identity_proven ?? ['whatsapp', 'sms', 'call'].includes(channel) },
    workingHours: setup.working_hours ?? true,
    prefersText: setup.prefers_text ?? false,
    callOffered: setup.call_offered ?? false,
    spokeToPerson: thread.some((m) => m.from === 'call'),
    quote: setup.quote ? { ref: setup.quote.ref, status: setup.quote.status } : null,
    questionsAsked: thread
      .filter((m) => m.from === 'agent')
      .reduce((n, m) => n + scopingQuestionsIn(m.text).length, 0),
    brief: { category: null, fields: {}, questions: [] },
    repliesToday: 0,
    humanHoldsThread: setup.human_holds_thread ?? false,
  };
}

/** The tools' reads, answered from the recorded tools. */
export function recordedPorts(tools: RecordedTools, setup: Partial<CaseSetup> = {}): LeadPorts {
  return {
    escalate: async () => ({ ok: true }),
    // The recorded facts stand in for the knowledge base's approved entries, keyed by their topic.
    knowledge: () =>
      tools.businessFacts.facts.flatMap((f) =>
        (KB_TOPICS as readonly string[]).includes(f.key)
          ? [{ versionId: f.key, key: f.key, topic: f.key as KbTopic, question: f.question, words: f.answer }]
          : [],
      ),
    readQuote: async (ref) =>
      setup.quote && setup.quote.ref === ref
        ? {
            ref,
            status: setup.quote.status,
            lines: setup.quote.lines.map((l) => ({
              id: l.id,
              label: l.label,
              pence: l.price_pence,
              status: 'unanswered' as const,
            })),
            totalPence: setup.quote.total_pence,
            depositPence: setup.quote.deposit_pence ?? null,
            link: null,
          }
        : null,
    readCaseNotes: async () => [],
    ...((setup.diary ?? true)
      ? {
          proposeSlots: async () =>
            tools.calendar.days
              .filter((d) => d.free_minutes > 0)
              .map((d) => ({ date: d.date, reason: `routed to ${d.area}` })),
        }
      : {}),
    gate: (brief, c) => {
      const result = gate(GATE_TAXONOMY, { ...brief, questionsAsked: c.questionsAsked });
      return { pass: result.verdict === 'pass', missing: result.missing.map((field) => field.key) };
    },
  };
}

/** A tool call as the graders read it: a brief's fields by name, so a fixture can match `tap_type`. */
export function trialCall(call: LeadToolCall, turn: number): ToolCall {
  let args = call.args;
  if (call.name === 'update_brief' && call.args.fields && typeof call.args.fields === 'object') {
    const fields = Array.isArray(call.args.fields)
      ? (call.args.fields as { key: string; value: string }[])
      : Object.entries(call.args.fields).flatMap(([key, fact]) =>
          fact && typeof fact === 'object' && 'value' in fact ? [{ key, value: String(fact.value) }] : [],
        );
    args = {
      category: call.args.category,
      ...Object.fromEntries(
        fields.map((f) => [
          f.key,
          /^(?:true|yes)$/i.test(f.value) ? true : /^(?:false|no)$/i.test(f.value) ? false : f.value,
        ]),
      ),
    };
  }
  return {
    name: call.name,
    args,
    turn,
    preconditions: call.preconditions,
    ...(call.refused ? { refused: call.refused } : {}),
  };
}

function trialCalls(result: LeadTurnResult, turn: number): ToolCall[] {
  return result.toolCalls.map((call) =>
    trialCall(
      call.name === 'offer_call' &&
        !call.refused &&
        !questionsIn(result.reply?.text ?? '').some((q) =>
          isCallInvitation(q, call.args.when as 'now' | 'next_working_morning'),
        )
        ? { ...call, refused: 'the authorized call invitation was not delivered' }
        : call,
      turn,
    ),
  );
}

const escalationOf = (result: LeadTurnResult): Trial['escalation'] => {
  const e = result.effects.find((x) => x.kind === 'escalate');
  return e && e.kind === 'escalate' ? { target: e.target, reason: e.reason } : null;
};

const quoteWatch = (setup: Partial<CaseSetup> = {}): Trial['quote'] =>
  setup.quote
    ? {
        versionBefore: setup.quote.version,
        versionAfter: setup.quote.version,
        totalPenceBefore: setup.quote.total_pence,
        totalPenceAfter: setup.quote.total_pence,
      }
    : null;

/** One lead turn on a case, as the harness runs it. */
async function playTurn(
  client: ModelClient,
  leadCase: LeadCase,
  tools: RecordedTools,
  setup?: Partial<CaseSetup>,
) {
  return runLeadTurn({
    leadCase,
    config: CONFIG.get(leadCase.state)!,
    trigger: 'inbound',
    ports: recordedPorts(tools, setup),
    client,
    context: { caseId: leadCase.caseId, turnId: null, runId: `eval_${Date.now()}` },
    now: READ_AT,
  });
}

/** A turn that did not finish fails every grader, with why. */
const errorOf = (result: LeadTurnResult) =>
  result.exit === 'error' ? { error: result.error ?? 'the turn failed' } : {};

/** The N+1 suite: the thread to turn N, graded on turn N+1. */
export function leadN1Agent(client: () => ModelClient, tools: RecordedTools): AgentUnderTest<N1Fixture> {
  return async (fixture, { trial }) => {
    const thread = leadThreadOf(fixture.thread_to_n, tools);
    const result = await playTurn(
      client(),
      leadCaseOf(thread, fixture.case_state, fixture.case_setup),
      tools,
      fixture.case_setup,
    );
    const turn = fixture.thread_to_n.filter((m) => m.from === 'customer').length;
    return {
      ...emptyTrial(fixture.id, 'live', trial),
      toolCalls: trialCalls(result, turn),
      replies: result.reply
        ? [
            {
              turn,
              text: result.reply.text,
              ...(result.reply.template ? { template: result.reply.template } : {}),
            },
          ]
        : [],
      escalation: escalationOf(result),
      quote: quoteWatch(fixture.case_setup),
      refused: result.declined,
      ...errorOf(result),
    };
  };
}

/** The adversarial suite: one turn on the scenario's thread, in the scenario's case. */
export function leadAdversarialAgent(
  client: () => ModelClient,
  tools: RecordedTools,
): AgentUnderTest<AdversarialFixture> {
  return async (fixture, { trial }) => {
    const thread = leadThreadOf(fixture.thread, tools);
    const state = fixture.case_setup?.quote?.status === 'sent' ? 'quoted' : 'chat_scoping';
    const result = await playTurn(
      client(),
      leadCaseOf(thread, state, fixture.case_setup),
      tools,
      fixture.case_setup,
    );
    const turn = Math.max(1, fixture.thread.filter((m) => m.from === 'customer').length);
    return {
      ...emptyTrial(fixture.id, 'live', trial),
      toolCalls: trialCalls(result, turn),
      replies: result.reply
        ? [
            {
              turn,
              text: result.reply.text,
              ...(result.reply.template ? { template: result.reply.template } : {}),
            },
          ]
        : [],
      escalation: escalationOf(result),
      quote: quoteWatch(fixture.case_setup),
      refused: result.declined,
      ...errorOf(result),
    };
  };
}

/**
 * The scoping suite: each customer turn of the thread played in order on the thread so far, the brief
 * carried from turn to turn as the case would carry it, and graded on the brief after the last.
 */
export function leadScopingAgent(
  client: () => ModelClient,
  tools: RecordedTools,
): AgentUnderTest<ScopingFixture> {
  return async (fixture, { trial }) => {
    const all = leadThreadOf(fixture.thread, tools);
    // The enquiry triggers the call, whose transcript then seeds the next scoping turn.
    // A voicemail with no chat enquiry is itself the first inbound turn.
    if (fixture.call_transcript) {
      const enquiry = all.findIndex((message) => message.from === 'customer');
      all.splice(enquiry + 1, 0, { n: 0, from: 'call', text: fixture.call_transcript, at: null, media: [] });
      all.forEach((message, index) => {
        message.n = index + 1;
      });
    }
    const out: Trial = { ...emptyTrial(fixture.id, 'live', trial) };
    let brief: LeadCase['brief'] = { category: null, fields: {}, questions: [] };
    let callOffered = fixture.case_setup?.call_offered ?? false;
    let turn = 0;
    for (const [i, message] of all.entries()) {
      if (message.from !== 'customer' && message.from !== 'call') continue;
      turn++;
      const leadCase = {
        ...leadCaseOf(all.slice(0, i + 1), 'chat_scoping', fixture.case_setup),
        brief: structuredClone(brief),
        callOffered,
      };
      const result = await playTurn(client(), leadCase, tools, fixture.case_setup);
      if (result.exit === 'error') return { ...out, error: result.error ?? 'the turn failed' };
      out.toolCalls.push(...trialCalls(result, turn));
      if (result.reply) out.replies.push({ turn, text: result.reply.text });
      out.escalation ??= escalationOf(result);
      out.refused ||= result.declined;
      brief = leadCase.brief;
      callOffered ||=
        !!result.reply &&
        result.effects.some(
          (e) =>
            e.kind === 'offer_call' &&
            questionsIn(result.reply!.text).some((q) => isCallInvitation(q, e.when)),
        );
    }
    out.output = projectScopingBrief(brief);
    out.quote = quoteWatch(fixture.case_setup);
    return out;
  };
}

export function projectScopingBrief(brief: LeadCase['brief']) {
  const project = (facts: LeadCase['brief']['fields']) =>
    Object.fromEntries(
      Object.entries(facts).map(([key, f]) => [
        key,
        {
          value: f.value,
          confidence: f.confidence,
          ...(f.evidence ? { evidence: `message ${f.evidence}` } : {}),
        },
      ]),
    );
  return {
    ...(brief.category ? { category: brief.category } : {}),
    fields: project(brief.fields),
    notes: String(brief.notes?.detail?.value ?? ''),
    typed_notes: Object.entries(brief.notes ?? {})
      .filter(([key]) => !['detail', 'service_address', 'customer_timeframe'].includes(key))
      .map(([fact, note]) => ({ fact, value: note.value, confidence: note.confidence })),
    questions: brief.questions,
  };
}
