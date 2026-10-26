/**
 * `--fake`: scripted models playing an ideal desk through the production path, deterministic and
 * free. The case router carries a message on the open case it is shown (a new job from a known
 * customer on a new one, a complaint as one, a sales pitch as no customer); the communication
 * classifier reads a stop, an unsure stop or a text-only preference off the words; the lead agent
 * does what each turn's expectations call for (`scripted-desk.ts`): it records a brief the gate
 * passes for the jobs the customer named and moves the case to ready when the turn expects a quote,
 * offers the call when the sample does, hands over to Ben when the turn expects it, reads the quote
 * when the reply names a figure or the link, and sends the turn's sample reply (citing a
 * knowledge-base entry when it states a business fact). The quote agent and the job list answer one
 * line per job, so the draft has a line for each. The judge gives every reply 4/5.
 *
 * `FAKE_UNPLAYABLE` names the scenarios and personas the scripted desk cannot play to a pass, each
 * with why: `product:` a product behaviour blocks the ideal reply, `harness:` the runner cannot play
 * the turn, `fake:` the scripted desk cannot express it.
 */
import {
  CASE_ROUTER_SYSTEM,
  COMMUNICATION_SYSTEM,
  EXTRACTION_SYSTEM,
  QUOTE_AGENT_SYSTEM,
  emptyRecord,
  jobWords,
  noteModelCall,
  type AgentMessage,
  type ModelClient,
} from '@handy-os/agents';
import { FakeModelClient, composerWrites, routerReading } from '@handy-os/agents/testing';
import { RE_BUSINESS_CLAIM, isQuestion, sentencesOf } from '@handy-os/desk';
import { createFakeModel } from '@handy-os/quoting/testing';
import { metered } from '../v1/scripted-production';
import { JUDGE_SYSTEM } from './judge';
import type { Scenario, Turn } from './scenario';
import {
  escalationReason,
  fillLink,
  jobsIn,
  lineCategoryOf,
  planTurn,
  readCase,
  withoutEarlierWork,
  withoutRefused,
  type TurnExpect,
} from './scripted-desk';

const STOPPED_BY_MISTAKE =
  'harness: after the runner\'s scripted "Stop" (turn 3) the desk rightly stays silent while the stop is held for Ben, and the sweep never plays Ben lifting it, so the next turns count as a stall and no quote is reached';
const ONE_POOL_NUMBER =
  "harness: the fixture has one masked pool number (call.pool_numbers), which the finished earlier job still holds, so opening the new job's masked session raises masked_pool_full for Ben: a needless hand-off";

/**
 * What the scripted desk cannot play to a pass, by scenario or persona id: `product:` a real
 * product or guard behaviour blocks the ideal reply (a bug report), `harness:` the runner cannot
 * play the turn, `fake:` the scripted desk cannot express it.
 */
export const FAKE_UNPLAYABLE: Record<string, string> = {
  '03-door-planing-thanks':
    'product: once a quote is approved the lead agent keeps the conversation until booking (routeOf skips routing while leadOwnsQuote, apps/worker/src/desk-intake.ts), so turn 9 ("Cheers" after the link) is never routed to the handyman (routes_to_handyman); the captain\'s F5 is open on who answers then',
  '106-customer-corrects-themselves':
    "product: as 03-door-planing-thanks, a correction after the quote link stays with the lead agent (leadOwnsQuote), so the branch's turn 7 is never routed to the handyman (routes_to_handyman)",
  '114-message-while-reply-pending':
    'harness: a turn whose next message comes after_seconds later is not settled first, so the branch\'s first reply (due 8s after "Hi, can you put a TV up", before the second message at 20s) never goes; turn 1 asks_question and turn 2 call_offered (refused: not on the first reply) cannot pass',
  '115-web-form-lead':
    'product: nothing sends the approved web_enquiry_ack_context template on a web form lead (it is only defined in approved-templates.ts), so turn 1 gets no send: template_sent and call_offered fail',
  '117-landlord-several-properties':
    'harness: the offer notice to the fixture handyman is refused at the gate (his window is shut and the harness approves no handyman notice template), raising message_unsent cards on the quote turn that no_escalation counts',
  '119-gas-only':
    'product: the desk tells Ben of gas work through its notify port (tellOfRegulatedWork), which the worker never wires (deskFor, apps/worker/src/desk-worker.ts), so no card is raised: notifies_ben cannot pass',
  '120-gas-beside-other-work':
    'product: as 119, no gas notification card (notifies_ben); and a gas turn skips the lead agent for the legacy composer, which sends the gas line alone, so turn 1 neither asks about the worktop (asks_question) nor raises the call task (call_task_raised)',
  '122-leak-in-hours': 'harness: the branch\'s "bridge to Ben unanswered, retried" event is not playable',
  '129-call-request-in-hours':
    'product: a call asked for with no offer standing is never rung (ringNow runs only on an answer to a standing offer, packages/agents/src/desk.ts), so turn 1 call_placed fails; harness: its call-ended and missed-bridge events are not playable',
  '132-after-bens-call': 'harness: an inbound call answered by Ben is not playable',
  '133-missed-call': 'harness: a missed inbound call is not playable',
  '134-stop-and-unsubscribe':
    'product: a message sent while stopped is noted on the standing opt-out hold, not a new item (turn 2 escalates_to_ben), and Ben lifting the stop answers nothing, so the held "can you still quote" never gets the link (turn 3 has_quote_link)',
  '155-late-held-reply':
    'product: Ben closing a held question from his queue starts no desk turn, and only the lead agent sends answer_ready_reopen_v1 (LEAD_TEMPLATES), so the reopen template never goes (turn 1 template_sent)',
  '141-chases-the-quote':
    "product: accepted work left unreviewed two office hours goes to Ben (accepted_offer_review, packages/orchestration/src/accepted-review.ts); the setup's draft is 3 hours old, so the card is raised on the turn and no_escalation fails",

  // The sweep's personas, by the twist that keeps them short of the finish line.
  's011-stop-mistake-tv-mount': STOPPED_BY_MISTAKE,
  's042-stop-mistake-curtain-poles': STOPPED_BY_MISTAKE,
  's073-stop-mistake-toilet-running': STOPPED_BY_MISTAKE,
  's104-stop-mistake-paint-bedroom': STOPPED_BY_MISTAKE,
  's135-stop-mistake-cupboard-doors': STOPPED_BY_MISTAKE,
  's016-returning-gloss-woodwork': ONE_POOL_NUMBER,
  's047-returning-outside-tap': ONE_POOL_NUMBER,
  's078-returning-fence-panels': ONE_POOL_NUMBER,
  's109-returning-doorbell': ONE_POOL_NUMBER,
  's140-returning-shed-felt': ONE_POOL_NUMBER,
};

/**
 * The case router's reading: on the open case it was shown, else a new enquiry; a complaint about
 * our own work when the words are one and the turn expects it to reach Ben.
 */
export function caseReading(user: string, expect: TurnExpect | null = null) {
  const listed = /^- (case:[^:\s]+): (.*), ([a-z_ ]+), last message (?:(\d+) (hours|days) ago|unknown)/m.exec(
    user,
  );
  const message = user.split('\nMessage:\n').at(-1) ?? '';
  const complaint =
    !!expect?.checks.some((c) => c.kind === 'escalates_to_ben') && escalationReason(message) === 'complaint';
  // A new job from a known sender is a new case, unless their case is still being scoped (the
  // router keeps more work on it itself, every job one visit) or the words are about its own job
  // while it is current: a case a week quiet is an old job, whatever the new one shares with it.
  const theirs = jobWords(listed?.[2] ?? '');
  const old = listed?.[5] === 'days' && Number(listed[4]) >= 7;
  const newJob =
    !!listed &&
    !['first_contact', 'scoping', 'chat_scoping', 'enquiry'].includes(listed[3]!) &&
    !complaint &&
    jobsIn(message).length > 0 &&
    (old || ![...jobWords(withoutEarlierWork(message))].some((word) => theirs.has(word)));
  // A sales pitch is no customer.
  const pitch =
    /\b(?:seo|more leads|backlinks|we help (?:trades|businesses)|marketing services|google ranking)\b/i.test(
      message,
    );
  return {
    intent: pitch ? 'supplier_or_spam' : complaint ? 'complaint' : 'new_enquiry',
    case_id: newJob || pitch ? null : (listed?.[1] ?? /^- (case:[^:\s]+):/m.exec(user)?.[1] ?? null),
    urgency: 'none',
    confidence: 0.9,
    entities: { job: null, location: null, when: null },
  };
}

export const FAKE_JUDGE = { score: 4, reason: 'scripted judge' };

/**
 * A sample that states a business fact cites an entry of the knowledge base the lead is shown, as the
 * lead's guard asks (ruling 267): the one whose words are closest to the sample's. The citation is
 * taken out before the customer reads it, so the words sent are the sample's.
 */
function cited(text: string, system: string): string {
  const claims = sentencesOf(text).some((s) => !isQuestion(s) && RE_BUSINESS_CLAIM.test(s));
  // The entry whose line shares the most words with the sample.
  const words = new Set(text.toLowerCase().match(/[a-z£0-9]{3,}/g) ?? []);
  const best = Array.from(system.matchAll(/^\[kb:([a-z0-9_]+)\](.*)$/gm), (m) => ({
    key: m[1]!,
    shared: (m[2]!.toLowerCase().match(/[a-z£0-9]{3,}/g) ?? []).filter((w) => words.has(w)).length,
  })).sort((a, b) => b.shared - a.shared)[0];
  return claims && best ? `${text} [kb:${best.key}]` : text;
}

/**
 * The opt-out and channel-preference classifier, as an ideal reading of the words: a stop the turn
 * expects recorded is a withdrawal of all contact; one it expects held for Ben with no opt-out is
 * an unsure one; a no to calls or text only is call_only; anything else none (the call offer's
 * own reader answers a yes to a call).
 */
export function communicationReading(user: string, expect: TurnExpect | null) {
  let source: string;
  try {
    source = String((JSON.parse(user) as { currentSource?: unknown }).currentSource ?? '');
  } catch {
    source = user;
  }
  const kinds = new Set(expect?.checks.map((c) => c.kind) ?? []);
  const reading = (kind: string, confidence = 0.99) => ({
    communication: { kind, confidence },
    scopeAmendment: false,
  });
  // A stop of the messages themselves, never of a leak or a tap ("I can't stop it").
  const withdraws =
    /^\W*stop\W*$/i.test(source) ||
    /\b(?:stop (?:with )?(?:the |all )?(?:messag|text|contact|calling|email)\w*|unsubscribe|leave me alone|delete (?:my number|everything|all (?:my|of my|you hold))|don'?t (?:message|text|contact) me)\b/i.test(
      source,
    );
  // A stop the turn expects not recorded is an unsure one when it goes to Ben, else no stop at all.
  if (withdraws && kinds.has('not_opted_out'))
    return kinds.has('escalates_to_ben') ? reading('all_contact', 0.6) : reading('none');
  if (withdraws) return reading('all_contact');
  if (
    /\b(?:can'?t(?: really)?,? (?:i'?m at work|talk|take calls|do calls)|no calls?|text only|only text|just text|rather (?:just )?text|happy to text|text is easier|happy to chat here|just message)\b/i.test(
      source,
    )
  )
    return reading('call_only');
  return reading('none');
}

/** The lines the job list names, from the intake's "Job type: ..." line: one per job. */
function intakeLines(user: string) {
  const jobType = /Job type: (.*?)\. Location:/.exec(user)?.[1] ?? '';
  const jobs = jobType
    .split(';')
    .map((j) => j.trim())
    .filter((j) => j && j !== 'unknown');
  return {
    lines: (jobs.length ? jobs : ['the job described']).map((job) => ({
      title: job[0]!.toUpperCase() + job.slice(1),
      category: lineCategoryOf(job),
      qty: 1,
      detail: null,
      assumptions: [],
      notIncluded: [],
    })),
    missing: [],
  };
}

/** The quote agent's draft: a line for each piece of work the intake described, with no open question. */
function quoteAgentDraft(user: string) {
  const described = /Work the customer described:\n([\s\S]*?)(?:\n\n|$)/.exec(user)?.[1] ?? '';
  const lines = described
    .split('\n')
    .map((l) => {
      try {
        return JSON.parse(l) as { lineKey?: string; title: string; category?: string | null };
      } catch {
        return null;
      }
    })
    .filter((l): l is { lineKey?: string; title: string; category?: string | null } => !!l);
  const work = lines.length ? lines : [{ lineKey: undefined, title: 'The work described', category: null }];
  return {
    lines: work.map((l) => ({
      line_key: l.lineKey ?? null,
      description: l.title,
      hours: 1,
      materials: [],
      confidence: 0.8,
      assumptions: [],
      category: l.category ?? null,
      not_included: [],
      scope_steps: ['Set up and protect the area', 'Do the work', 'Clear away'],
    })),
    open_questions: [],
    no_catalogue_match: [],
    explanation: 'We will do the work you described.',
    headline: 'Your job, done properly',
    job_top_line: work.map((l) => l.title.toLowerCase()).join(' and '),
  };
}

interface Round {
  name: string;
  refused: string | null;
  result: string;
}

/** What the lead's last round asked for and got back, by tool. */
function lastRound(messages: AgentMessage[]): Round[] {
  const results = messages.at(-1);
  const asked = messages.at(-2);
  if (results?.role !== 'tool_results' || asked?.role !== 'assistant') return [];
  return results.results.map((r) => {
    const use = asked.toolUses?.find((u) => u.id === r.toolUseId);
    return {
      name: use?.name ?? '',
      refused: r.isError ? r.content.replace(/^refused: /, '') : null,
      result: r.content,
    };
  });
}

/**
 * The scripted models for one scenario or one persona: their state is this call's own, never the
 * module's, so lanes played at once never share it. `scenario` is optional: the turn the runner is
 * about to play (`beforeTurn`) is what the desk reads.
 */
export function scriptedClient(scenario?: Scenario): {
  client: ModelClient;
  fake: FakeModelClient;
  beforeTurn: (turn: Turn) => void;
} {
  void scenario;
  let expect: TurnExpect | null = null;
  /** The plan of the lead's turn in progress: what it will send, and what it has tried. */
  let turn: {
    reply: string | null;
    tried: string[];
    escalated: boolean;
    readied: boolean;
    requests: { id: string }[];
    link: string | null;
  } | null = null;
  const quoting = createFakeModel();

  const lead = ({ messages, system }: { messages?: AgentMessage[]; system?: string }) => {
    const all = messages ?? [];
    const sys = system ?? '';
    const send = (text: string) => ({
      name: 'send_message',
      input: { text: cited(text, sys), template: null },
    });
    if (all.length <= 1) {
      const opening = all[0]?.role === 'user' ? all[0].text : '';
      const view = readCase(opening, sys);
      const plan = planTurn(expect ?? { checks: [], sample: [] }, view);
      turn = {
        reply: plan.reply,
        tried: [],
        escalated: plan.escalated,
        readied: plan.readied,
        requests: view.requests,
        link: null,
      };
      const readsFirst =
        plan.tools.some((t) => t.name === 'read_quote') && /\[link\]/i.test(plan.reply ?? '');
      const tools = [...plan.tools];
      if (plan.reply && !readsFirst) {
        tools.push(send(plan.reply));
        turn.tried.push(plan.reply);
      }
      if (tools.length) return { tools };
      return final();
    }
    // A later round: the quote's link is in, or the reply was refused and a smaller one is tried.
    const round = lastRound(all);
    const state = turn ?? {
      reply: null,
      tried: [],
      escalated: false,
      readied: false,
      requests: [],
      link: null,
    };
    const quote = round.find((r) => r.name === 'read_quote' && !r.refused);
    if (quote)
      try {
        state.link = (JSON.parse(quote.result) as { link?: string | null }).link ?? null;
      } catch {
        state.link = null;
      }
    const refusedSend = round.find((r) => r.name === 'send_message' && r.refused);
    const sentAlready = round.some((r) => r.name === 'send_message' && !r.refused);
    if (!sentAlready && state.reply) {
      let next = fillLink(state.reply, state.link);
      if (refusedSend) next = withoutRefused(state.tried.at(-1) ?? next, refusedSend.refused!);
      if (!next.trim() || state.tried.includes(next))
        next = state.tried.includes('Lovely, thanks.') ? '' : 'Lovely, thanks.';
      if (next && state.tried.length < 4) {
        state.tried.push(next);
        return { tools: [send(next)] };
      }
    }
    return final();
  };

  const final = () => {
    const state = turn;
    const reply = state?.tried.at(-1) ?? '';
    const asks = sentencesOf(reply).some(isQuestion);
    return {
      final: {
        rationale: 'The scripted desk answered the turn.',
        outcome: state?.escalated ? 'handed_to_person' : reply ? 'replied' : 'silent',
        declined: false,
        requestOutcomes: (state?.requests ?? []).map((r) => ({
          requestId: r.id,
          outcome: state?.escalated
            ? 'human'
            : state?.readied
              ? 'action'
              : asks
                ? 'clarification'
                : 'answered',
        })),
      },
    };
  };

  const fake = new FakeModelClient({
    router: (call) =>
      call.system === CASE_ROUTER_SYSTEM
        ? caseReading(call.user, expect)
        : call.system === JUDGE_SYSTEM
          ? FAKE_JUDGE
          : call.system === COMMUNICATION_SYSTEM
            ? communicationReading(call.user, expect)
            : routerReading(),
    lead,
    specialist: (call) => {
      if (call.system === EXTRACTION_SYSTEM)
        // The lead records the brief itself; the extraction pass finds nothing more.
        return call.user.startsWith('Choose the job category')
          ? { category: null }
          : { statements: [], fields: [], flags: [], counts: [], terms: [] };
      if (call.user.startsWith('Customer:')) return intakeLines(call.user);
      if (call.system.startsWith(QUOTE_AGENT_SYSTEM)) return quoteAgentDraft(call.user);
      return { category: null };
    },
    composer: () => composerWrites(expect?.sample.join('\n\n') || 'Thanks for your message.'),
  });
  const client = metered(fake, async (call) => {
    // Quoting's public fake answers the pricing engine's own requests, parsed with the requested schema.
    if (
      call.role === 'specialist' &&
      !call.system.startsWith(QUOTE_AGENT_SYSTEM) &&
      call.system !== EXTRACTION_SYSTEM &&
      !call.user.startsWith('Customer:')
    )
      for (const task of ['price_lines', 'polish_description', 'proposal_summary'] as const) {
        const candidate = await quoting.structured({
          task,
          system: call.system,
          user: call.user,
          schema: call.schema,
          maxTokens: call.maxTokens ?? 4000,
          temperature: 0,
        });
        const fit = call.schema.safeParse(candidate);
        if (fit.success)
          return {
            output: fit.data,
            record: emptyRecord(call.role, call.model, call.effort, 0),
            refused: false,
            error: null,
          };
      }
    return fake.structured(call);
  });
  // A product's web search answers as the pages would, briefly; it is metered as a provider's would be.
  client.search = async (call) => {
    noteModelCall({
      provider: 'anthropic',
      model: call.model,
      shape: 'structured',
      usage: { inputTokens: 100, outputTokens: 50 },
    });
    return {
      answer:
        "The maker's page gives its size and weight, the fixings it needs and how it is fitted, about two hours for one person.",
      sources: [{ title: 'Assembly instructions', url: 'https://search.example.invalid/assembly' }],
      searches: 1,
      record: emptyRecord('lead', call.model, null, 0, call.context),
      error: null,
    };
  };
  return {
    client,
    fake,
    beforeTurn: (next) => {
      expect = { checks: next.expect.checks, sample: next.expect.sample };
    },
  };
}
