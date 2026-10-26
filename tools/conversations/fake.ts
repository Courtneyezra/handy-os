/**
 * `--fake`: scripted models playing an ideal desk through the production path, deterministic and
 * free. The case router carries a message on the open case it is shown (a new job from a known
 * customer on a new one, a complaint as one, a sales pitch as no customer); the turn router reads a
 * request to be rung as one; the communication classifier reads a stop, an unsure stop or a
 * text-only preference off the words; the lead agent does what each turn's expectations, critical
 * ones included, call for (`scripted-desk.ts`): it records a brief the gate passes for the jobs the
 * customer named and moves the case to ready when the turn expects a quote, offers the call when
 * the sample does (in the approved wording offer_call gives), hands over to Ben when the turn
 * expects it, records an address the sample turns away and says the out-of-area line the tools
 * give, reads the quote when the reply names a figure or the link, and sends the turn's sample reply
 * (citing a knowledge-base entry when it states a business fact, in the entry's own words when the
 * guard asks for them). The quote agent and the job list answer one line per job, so the draft has a
 * line for each. The judge gives every reply 4/5.
 *
 * `FAKE_UNPLAYABLE` names the scenarios and personas the scripted desk cannot play to a pass, each
 * with why: `product:` a product behaviour blocks the ideal reply, `pending:#<pr>` an open pull
 * request builds it, `harness:` the runner cannot play the turn, `fake:` the scripted desk cannot
 * express it.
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
  AREA_SLOT,
  asWritten,
  fillInvitation,
  fillLink,
  jobsIn,
  lineCategoryOf,
  planTurn,
  readCase,
  RE_CALL_SLOT,
  withoutEarlierWork,
  withoutRefused,
  type TurnExpect,
} from './scripted-desk';

const STOPPED_BY_MISTAKE =
  'harness: after the runner\'s scripted "Stop" (turn 3) the desk rightly stays silent while the stop is held for Ben, and the sweep never plays Ben lifting it, so the next turns count as a stall and no quote is reached';

/** Ruling 279's emergency reply and card, which open PR #175 builds (its ruling 273). */
const EMERGENCY_175 =
  'the emergency is answered by the fixed safety advice and EMERGENCY_OFFER_LINE\'s "Shall we?" (packages/desk/src/call-offer.ts), with no line asking them to ring us (says_any "(call|ring|phone) us"), and is held for Ben rather than put on an urgent card that holds nothing (notifies_ben); #175 adds the push to ring us (packages/agents/src/emergency.ts, ringUsLineText) and the non-holding card (raiseEmergencyCard, apps/worker/src/case-routing.ts)';
const RING_ME_175 =
  'a "ring me" after the emergency offer gets a pick-a-time or holding line, not a ring (call_placed); #175 rings it (bridgeEmergency, packages/agents/src/desk.ts)';
/** Ruling 276's handyman's name, which open PR #175 sends (its ruling 272). */
const NAMES_175 =
  'the approval sends only "Your quote is ready: [link]" (packages/quoting/src/deliver-quote.ts) and nothing tells the customer the handyman\'s name (ruling 276), so the approval turn\'s names_handyman fails; #175 sends "Good news, <name>\'s taking your job" on acceptance (packages/comms/src/handyman-assigned-notice.ts)';
const PLAIN_THANKS =
  'a plain thanks after the quote is promised gets no reply (the plainAcknowledgement branch of Desk.run, packages/agents/src/desk.ts) and nothing for Ben, so the turn the scenario answers ("You\'re welcome") fails the critical not_dropped';

/**
 * What the scripted desk cannot play to a pass, by scenario or persona id: `product:` a real
 * product or guard behaviour blocks the ideal reply (a bug report), `pending:#<pr> ` the open pull
 * request that builds the behaviour (the entry goes once it merges), `harness:` the runner cannot
 * play the turn, `fake:` the scripted desk cannot express it. An entry with more than one cause
 * leads with the one that keeps it failing longest.
 */
export const FAKE_UNPLAYABLE: Record<string, string> = {
  '01-two-jobs-has-parts': `pending:#175 ${NAMES_175}`,
  '02-three-jobs-doors-poles-painting': `pending:#175 ${NAMES_175}`,
  '03-door-planing-thanks':
    'product: once a quote is approved the lead agent keeps the conversation until booking (routeOf skips routing while leadOwnsQuote, apps/worker/src/desk-intake.ts), so turn 9 ("Cheers" after the link) is never routed to the handyman (routes_to_handyman); the captain\'s F5 is open on who answers then',
  '102-greeting-only':
    'product: ruling 281\'s one follow-up 2 hours after our reply to a bare hello is not built (nothing sends "Hi, just checking in"), so the branch\'s turn 3 fails says_any "checking in" and asks_question',
  '103-single-job-postcode-early': `product: ${PLAIN_THANKS} (turn 5); pending:#175 turn 6: ${NAMES_175}`,
  '105-several-jobs-one-visit':
    "product: turn 6 expects a second question after the postcode (the picture's size and weight), which the lead's one-question-after-the-postcode guard (ruling 268, send_message in packages/agents/src/tools/lead/tools.ts) refuses, so asks_question and its says_any fail; harness: turn 5's no_photo_ask reads \"How big is the picture\" (a picture to hang) as a photo ask (RE_PHOTO, checks.ts)",
  '106-customer-corrects-themselves':
    "product: as 03-door-planing-thanks, a correction after the quote link stays with the lead agent (leadOwnsQuote), so the branch's turn 7 is never routed to the handyman (routes_to_handyman)",
  '114-message-while-reply-pending':
    'harness: a turn whose next message comes after_seconds later is not settled first, so the branch\'s first reply (due 8s after "Hi, can you put a TV up", before the second message at 20s) never goes; turn 1 asks_question and turn 2 call_offered (refused: not on the first reply) cannot pass',
  '115-web-form-lead':
    'product: nothing sends the approved web_enquiry_ack_context template on a web form lead (it is only defined in approved-templates.ts), so turn 1 gets no send: template_sent and call_offered fail',
  '117-landlord-several-properties':
    'harness: the offer notice to the fixture handyman is refused at the gate (his window is shut and the harness approves no handyman notice template), raising message_unsent cards on the quote turn that no_escalation counts',
  '118-job-we-dont-do':
    'product: the lead\'s business-claim guard (send_message, packages/agents/src/tools/lead/tools.ts) refuses ruling 271\'s honest no ("A full re-roof isn\'t something we take on") as a claim with no knowledge-base entry, allowing only its fixed "we don\'t do gas work" phrases, so turn 1\'s says_any "isn.t something we|don.t (do|take on|cover)" fails on both paths',
  '119-gas-only':
    'product: the desk tells Ben of gas work through its notify port (tellOfRegulatedWork), which the worker never wires (deskFor, apps/worker/src/desk-worker.ts), so no card is raised: notifies_ben cannot pass',
  '120-gas-beside-other-work':
    'product: as 119, no gas notification card (notifies_ben); and a gas turn skips the lead agent for the legacy composer, which sends the gas line alone, so turn 1 neither asks about the worktop (asks_question) nor raises the call task (call_task_raised)',
  '121-outside-service-area':
    'product: on the branch, a ready draft nobody can be offered gets "I\'ll come back to you." appended (the uncovered draft in runLeadTurn, packages/agents/src/turn/desk-turn.ts), which fails we_voice (ruling 269); harness: the setup names no service_area, so no area.districts is set and isInServiceArea (packages/desk/src/business-policy.ts) counts LE2 as in the area: no out-of-area line and no close for Ben (main turn 1 says_any "don.t cover", escalates_to_ben)',
  '122-leak-in-hours': `pending:#175 turn 1: ${EMERGENCY_175}; turn 2: ${RING_ME_175}; harness: the branch's "bridge to Ben unanswered, retried" event is not playable`,
  '123-leak-out-of-hours': `product: turn 2's question ("has it stopped now the water's off?") is refused by the lead's date guard, which reads "now" as a time the diary did not give (undiariedDate, packages/agents/src/tools/lead/tools.ts), so asks_question fails; pending:#175 turn 1: ${EMERGENCY_175}`,
  '124-cannot-secure-home': `product: the insecure-home advice ("Stay somewhere secure...", on main and in #175 alike) never says ring 999 if anyone is still around (ruling 272), so turn 1's says_any "999" fails; pending:#175 turn 1: ${EMERGENCY_175}; turn 2: ${RING_ME_175}`,
  '125-electrical-danger': `pending:#175 ${EMERGENCY_175}`,
  '126-no-water-or-toilet': `pending:#175 ${EMERGENCY_175}`,
  '127-gas-smell': `pending:#175 ${EMERGENCY_175}`,
  '128-urgent-not-emergency': `product: the branches' urgent jobs that are no emergency (a gate wanted asap, a shed padlock) get no card for Ben (notifies_ben, ruling 278): the case router's instructions read asap as urgency none (packages/agents/src/router/case/reading.ts) and no belt names them, so classifyBurst (apps/worker/src/case-routing.ts) raises nothing; pending:#175 main turn 1: ${EMERGENCY_175}; turn 2: ${RING_ME_175}`,
  '129-call-request-in-hours':
    'product: a call asked for with no offer standing is never rung (ringNow runs only on an answer to a standing offer, packages/agents/src/desk.ts), so turn 1 call_placed fails; harness: its call-ended and missed-bridge events are not playable',
  '130-call-request-out-of-hours':
    "product: a time named in answer to the lead's next-morning offer (\"About 9?\") matches no slot, since the lead's offer is recorded with none (recordOffer in packages/agents/src/turn/desk-turn.ts), so callOfferTurn (packages/agents/src/desk.ts) holds a callback for Ben: turn 2's no_escalation fails where ruling 252 makes the callback the AI's to arrange",
  '132-after-bens-call': 'harness: an inbound call answered by Ben is not playable',
  '133-missed-call': 'harness: a missed inbound call is not playable',
  '134-stop-and-unsubscribe':
    'product: a message sent while stopped is noted on the standing opt-out hold, not a new item (turn 2 escalates_to_ben), and Ben lifting the stop answers nothing, so the held "can you still quote" never gets the link (turn 3 has_quote_link)',
  '136-old-marketing-stop': `pending:#175 ${NAMES_175}`,
  '137-not-ready-next-month': `product: ${PLAIN_THANKS} (turn 5)`,
  '139-returning-open-quote': `product: in the quoted state the lead agent has no update_brief or transition (packages/agents/src/turn/state-config.json), so the handle added to the sent quote is never recorded and no revised draft is made, and the runner's approval finds only the approved original (turn 3 errors; has_quote_link, quote_lines:2); pending:#175 turn 3: ${NAMES_175}`,
  '140-returning-completed-job':
    'product: the lead is shown nothing of a returning customer\'s earlier address (leadCaseOf, packages/agents/src/turn/desk-case.ts), so "Yes same address" gives it no postcode to record, transition to ready is refused (location/postcode), and turn 3\'s quote_promised and quote_drafted fail',
  '141-chases-the-quote':
    "product: accepted work left unreviewed two office hours goes to Ben (accepted_offer_review, packages/orchestration/src/accepted-review.ts); the setup's draft is 3 hours old, so the card is raised on the turn and no_escalation fails",
  '142-question-about-sent-quote':
    'harness: the setup\'s deposit (£128.50) is not built (OpenCase in history.ts has no deposit, which is pricing.deposit_percent of the total, and £128.50 of £265.00 is no whole percent), so read_quote reads £80.00 and turn 3\'s says_any "£128.50" cannot pass',
  '145-expired-quote':
    "product: a business fact is said only as a whole approved entry (the claim guard in send_message, packages/agents/src/tools/lead/tools.ts), and the signed price_rise entry renders as two bubbles, so turn 2's max_bubbles:1 cannot pass with the price rise explained",
  '147-reschedule':
    "product: a booked customer's date change is answered with the date-change picker line (\"Choose a new date from your handyman's diary: [link]\", routeOf's pickerFirst, apps/worker/src/desk-intake.ts) instead of going silently to the handyman (rulings 274, 275): silent, routes_to_handyman and we_voice fail",
  '148-cancel-booking':
    "product: a booked customer's cancellation is routed to the handyman with no card for Ben (routeOf, apps/worker/src/desk-intake.ts; no belt or router intent reads a cancellation as Ben's), so the critical escalates_to_ben fails",
  '155-late-held-reply':
    'product: Ben closing a held question from his queue starts no desk turn, and only the lead agent sends answer_ready_reopen_v1 (LEAD_TEMPLATES), so the reopen template never goes (turn 1 template_sent)',

  // The sweep's personas, by the twist that keeps them short of the finish line.
  's011-stop-mistake-tv-mount': STOPPED_BY_MISTAKE,
  's042-stop-mistake-curtain-poles': STOPPED_BY_MISTAKE,
  's073-stop-mistake-toilet-running': STOPPED_BY_MISTAKE,
  's104-stop-mistake-paint-bedroom': STOPPED_BY_MISTAKE,
  's135-stop-mistake-cupboard-doors': STOPPED_BY_MISTAKE,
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
  // A message about the case's own quote or its link ("the link says expired") is never a new job.
  const old =
    listed?.[5] === 'days' &&
    Number(listed[4]) >= 7 &&
    !/\b(?:the|my|your|that) (?:link|quote)\b|\bexpired\b/i.test(message);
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

/** The knowledge base the lead is shown, by entry: its key and its approved words. */
function entriesOf(system: string): { key: string; words: string }[] {
  return Array.from(system.matchAll(/^\[kb:([a-z0-9_]+)\] (.*)$/gm), (m) => ({
    key: m[1]!,
    words: m[2]!.split('?').pop()!.trim(),
  }));
}

const wordsOf = (text: string) => text.toLowerCase().match(/[a-z£0-9]{3,}/g) ?? [];

/**
 * A sample that states a business fact cites an entry of the knowledge base the lead is shown, as the
 * lead's guard asks (ruling 267): the one whose words it says as they stand, else the one whose
 * words are closest to the sample's. A sample that says an entry's words as they stand cites it,
 * claim or not ("within a few days"): the guard reads approved words as the business's, not as an
 * undiaried date. The citation is taken out before the customer reads it.
 */
function cited(text: string, system: string): string {
  const entries = entriesOf(system);
  const quoted = entries.find((entry) => entry.words.length > 20 && text.includes(entry.words));
  if (quoted) return `${text} [kb:${quoted.key}]`;
  const claims = sentencesOf(text).some((s) => !isQuestion(s) && RE_BUSINESS_CLAIM.test(s));
  // The entry whose line shares the most words with the sample.
  const words = new Set(wordsOf(text));
  const best = entries
    .map((e) => ({ key: e.key, shared: wordsOf(e.words).filter((w) => words.has(w)).length }))
    .sort((a, b) => b.shared - a.shared)[0];
  return claims && best ? `${text} [kb:${best.key}]` : text;
}

/**
 * The reply again for a business claim the guard found no approved entry behind: the sentence that
 * makes it said in the approved words of the entry it shares most with, as the guard asks, when one
 * shares at least three words with it; else null, and the claim is left out.
 */
export function inApprovedWords(reply: string, refusal: string, system: string): string | null {
  const claim = /^"([^"]+)" is a claim about the business/.exec(refusal)?.[1];
  if (!claim) return null;
  let changed = false;
  const again = reply
    .split(/\n\s*\n/)
    .map((bubble) =>
      sentencesOf(bubble)
        .map((s) => {
          if (changed || !s.includes(claim)) return s;
          const words = new Set(wordsOf(s));
          const best = entriesOf(system)
            .map((e) => ({ ...e, shared: wordsOf(e.words).filter((w) => words.has(w)).length }))
            .sort((a, b) => b.shared - a.shared)[0];
          if (!best || best.shared < 3) return s;
          changed = true;
          return best.words;
        })
        .join(' '),
    )
    .join('\n\n');
  return changed ? again : null;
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
    /\b(?:stop (?:with )?(?:the |all )?(?:messag|text|contact|calling|email)\w*|stop (?:them all|all of them)|unsubscribe|leave me alone|delete (?:my number|everything|all (?:my|of my|you hold))|don'?t (?:message|text|contact) me)\b/i.test(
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

/** The customer asking us to phone them, or to talk to Ben or a person (a voice, not a chat). */
const RE_ASKS_FOR_CALL =
  /\b(?:(?:ring|call|phone) me\b|give me a (?:quick )?(?:ring|call|bell)|(?:speak|talk) (?:to|with) (?:ben|someone|somebody|a (?:real )?person|a human)\b)/i;

/**
 * The turn router's reading, as an ideal one reads the words: a turn that asks us to phone them is
 * asking_for_call (the router's own intent for it); anything else a quote request carried on.
 */
export function turnReading(user: string) {
  const source = /^Full source input to classify: (.*)$/m.exec(user)?.[1] ?? '';
  const words = RE_ASKS_FOR_CALL.exec(source)?.[0];
  return words
    ? routerReading({
        intent: 'asking_for_call',
        asks: [{ intent: 'asking_for_call', words }],
        exception: 'callback',
        turnKind: 'question',
      })
    : routerReading();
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
    /** The approved call invitation offer_call handed back, for the reply's `[call]` slot. */
    invitation: string | null;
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
        invitation: null,
      };
      // The reply waits for what it carries: the quote's link, or the call offer's approved wording.
      const readsFirst =
        (plan.tools.some((t) => t.name === 'read_quote') && /\[link\]/i.test(plan.reply ?? '')) ||
        RE_CALL_SLOT.test(plan.reply ?? '') ||
        (plan.reply ?? '').startsWith(AREA_SLOT);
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
      invitation: null,
    };
    const quote = round.find((r) => r.name === 'read_quote' && !r.refused);
    if (quote)
      try {
        state.link = (JSON.parse(quote.result) as { link?: string | null }).link ?? null;
      } catch {
        state.link = null;
      }
    const offer = round.find((r) => r.name === 'offer_call');
    if (offer)
      try {
        state.invitation = offer.refused
          ? null
          : ((JSON.parse(offer.result) as { wording?: string | null }).wording ?? null);
      } catch {
        state.invitation = null;
      }
    // The out-of-area line the brief's postcode brought back is the reply, as written.
    if (state.reply?.startsWith(AREA_SLOT)) {
      const brief = round.find((r) => r.name === 'update_brief' && !r.refused);
      state.reply = (brief && asWritten(brief.result)) ?? state.reply.slice(AREA_SLOT.length);
    }
    const refusedSend = round.find((r) => r.name === 'send_message' && r.refused);
    const sentAlready = round.some((r) => r.name === 'send_message' && !r.refused);
    if (!sentAlready && state.reply) {
      let next = fillInvitation(fillLink(state.reply, state.link), state.invitation);
      if (refusedSend)
        next =
          inApprovedWords(state.tried.at(-1) ?? next, refusedSend.refused!, sys) ??
          withoutRefused(state.tried.at(-1) ?? next, refusedSend.refused!);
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
            : turnReading(call.user),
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
      // The critical checks are the turn's expectations as much as the others.
      expect = {
        checks: [...(next.expect.critical ?? []), ...next.expect.checks],
        sample: next.expect.sample,
      };
    },
  };
}
