/**
 * The one next step of a scoping turn, worked out in code (the architecture check's gap 2, 30 Oct
 * 2026). Code already knew what comes next (what the gate still needs, whether the call or the video
 * ask is due, whether the postcode is, the one question after it), but handed it to the lead as
 * advice and enforced it only by refusal, so a turn could run out of tries with the customer left
 * with nothing (golden 03 door planing: eight refusals at the postcode, held with no reply). Now
 * the step goes on one line at the top of the case, every refusal names it, and after two refusals
 * the turn may only take it (`offStep`). The lead still words it, and still answers what the
 * customer said first.
 *
 * The order: the call when it is due (rulings 258, 266, 270), then the one video ask (rulings 265,
 * 282), then a question still open, then what the gate still needs, then the hidden price detail
 * (ruling 268), then the postcode on its own (ruling 264), then ready (rulings 3, 268). A step that
 * would ask nothing more lets go what cannot be had and moves the case to ready.
 *
 * Null outside scoping, before the job has a category (finding out what it is stays the lead's), and
 * on a nudge or a released question. Pure: it reads the case.
 */
import type { LeadTool, StateConfigEntry } from '@handy-os/contracts';
import type { GateMissingField } from '@handy-os/domain';
import { hiddenDetailWords, hiddenDetailsOpen, type HiddenDetail } from '../tools/lead/hidden-details';
import { RE_REMINDER, type OpenQuestion } from '../tools/lead/questions';
import {
  NOT_KNOWN,
  RE_MEDIA_ASK,
  briefHasPostcode,
  callWantedFirst,
  caseQuestionBudget,
  jobDetailAsks,
  mediaAsksIn,
  questionAfterPostcode,
  reopenUnaskable,
  scopingStillNeeded,
  unansweredQuestions,
} from '../tools/lead/tools';
import type { LeadCase, LeadEffect, LeadTrigger } from '../tools/lead/types';

export type NextStep =
  | { kind: 'offer_call' }
  | { kind: 'ask_video' }
  | { kind: 'settle'; question: OpenQuestion; then: NextStep }
  | { kind: 'ask_field'; field: Pick<GateMissingField, 'key' | 'label'> }
  | { kind: 'ask_hidden'; detail: HiddenDetail }
  | { kind: 'ask_postcode' }
  | { kind: 'let_go_ready'; keys: string[] }
  | { kind: 'ready' };

/**
 * Call first (rulings 258, 266): the job is on the brief and the desk has already answered once, so
 * the customer has said what they want and this is not the first reply. The scoping state only, for
 * a customer the call may be offered to.
 */
export function callDue(c: LeadCase): boolean {
  return (
    !!c.callFirst &&
    callWantedFirst(c) &&
    c.state === 'chat_scoping' &&
    !c.callOffered &&
    !c.prefersText &&
    !c.spokeToPerson &&
    !!c.brief.fields.job_type &&
    c.thread.some((m) => m.from === 'agent')
  );
}

/**
 * The photo ask is due (rulings 3, 265, 270): the job is described and we have replied once, no photo
 * or video was asked for (by us or by Ben) or sent, and no call is still to come first (several jobs wait for the call
 * to be offered and turned down or left).
 */
export function photoDue(c: LeadCase): boolean {
  return (
    c.state === 'chat_scoping' &&
    !!c.brief.fields.job_type &&
    c.thread.some((m) => m.from === 'agent') &&
    !c.thread.some((m) => m.media.length > 0) &&
    mediaAsksIn(c.thread) === 0 &&
    (!callWantedFirst(c) || !c.callFirst || c.callOffered || c.prefersText || c.spokeToPerson)
  );
}

/** A call can still be offered on this case: for the budget's end, not only when call-first makes it due. */
const callStillOffered = (c: LeadCase) =>
  !!c.callFirst && !c.callOffered && !c.prefersText && !c.spokeToPerson && !c.callDeclined;

/** The case's next step, or null where the lead keeps the choice. */
export function nextStep(c: LeadCase, trigger: LeadTrigger, config: StateConfigEntry): NextStep | null {
  if (c.state !== 'chat_scoping') return null;
  if (trigger === 'scoped') return { kind: 'ready' };
  if (trigger !== 'inbound') return null;
  if (!c.brief.category || !c.brief.fields.job_type) return null;
  const ctx = { leadCase: c, config };
  const reopened = c.brief.reopened?.fields ?? [];
  if (reopened.length) {
    const missing = reopened.filter((f) => c.brief.fields[f.key] === undefined);
    if (!missing.length) return { kind: 'ready' };
    return reopenUnaskable(ctx)
      ? { kind: 'let_go_ready', keys: missing.map((f) => f.key) }
      : { kind: 'ask_field', field: missing[0]! };
  }
  if (callDue(c)) return { kind: 'offer_call' };
  if (photoDue(c)) return { kind: 'ask_video' };
  const settled = afterQuestions(c, config);
  const open = unansweredQuestions(c)[0];
  return open ? { kind: 'settle', question: open, then: settled } : settled;
}

/** The step once the open questions are settled: what the gate still needs, the hidden detail, the postcode, ready. */
function afterQuestions(c: LeadCase, config: StateConfigEntry): NextStep {
  const needed = scopingStillNeeded(c);
  const afterPostcode = questionAfterPostcode(c);
  const budgetSpent = c.questionsAsked >= caseQuestionBudget(c, config);
  if (needed.length) {
    if (afterPostcode?.answered) return { kind: 'let_go_ready', keys: needed.map((f) => f.key) };
    if (budgetSpent)
      return callStillOffered(c)
        ? { kind: 'offer_call' }
        : { kind: 'let_go_ready', keys: needed.map((f) => f.key) };
    // A field a photo settles is the one media ask, made once (photoDue); in words, ask the rest first.
    const field = needed.find((f) => f.evidence !== 'photo') ?? needed[0]!;
    return { kind: 'ask_field', field };
  }
  const hidden = hiddenDetailsOpen(c)[0];
  const postcode = briefHasPostcode(c);
  if (hidden && !budgetSpent && !afterPostcode) return { kind: 'ask_hidden', detail: hidden };
  if (!postcode) return { kind: 'ask_postcode' };
  return { kind: 'ready' };
}

/** The step as the case names it to the lead: what to do, in one line. */
export function nextStepWords(step: NextStep): string {
  switch (step.kind) {
    case 'offer_call':
      return "offer the call with offer_call, its invitation as the reply's last bubble, with no question about the job beside it";
    case 'ask_video':
      return 'ask once for a short video with them talking us through it (a photo only for a label, a serial plate or a single measurement), as a light request, in a reply that asks nothing else';
    case 'settle':
      return `if their latest message answers ${step.question.id} (${JSON.stringify(step.question.text)}), settle it with update_brief settled_questions, then ${nextStepWords(step.then)}; if it does not, remind them of it once ("Just checking, ...") and ask nothing else`;
    case 'ask_field':
      return `ask about ${step.field.key} (${step.field.label}), one question, unless their latest message gives it; then ask about the next detail scoping still needs`;
    case 'ask_hidden':
      return `ask once about the hidden price detail ${hiddenDetailWords(step.detail)}, unless their latest message says it; it never holds the quote`;
    case 'ask_postcode':
      return `ask for the postcode plainly and on its own ("What's the postcode for the job?"), with no other question beside it`;
    case 'let_go_ready':
      return `ask nothing more: record ${step.keys.join(', ')} as "${NOT_KNOWN}" with update_brief at confidence 0.9 from the customer's latest message, for the handyman to check on arrival, then move the case to ready with transition and tell them you'll get their price over`;
    case 'ready':
      return "ask nothing more: move the case to ready with transition and tell them you'll get their price over";
  }
}

/** The line at the top of the case. */
export function nextStepLine(step: NextStep): string {
  return `Next step, worked out from the case: ${nextStepWords(step)}. Answer anything they asked first; take another step only when their latest message changes what comes next (it gives what you would ask, or raises something for Ben).`;
}

/** The tools a turn locked to its step may still call: reads, the brief, the reply, and every route to a person. */
const ALWAYS: readonly LeadTool[] = [
  'update_brief',
  'send_message',
  'analyse_media',
  'business_facts',
  'read_case_notes',
  'read_quote',
  'flag_human',
  'escalate',
];

const RE_POSTCODE_ASK = /\bpost\s?code\b/i;

/** The step a turn takes once nothing it asked about is still open: what a reply may ask under the lock. */
const asked = (step: NextStep): NextStep => (step.kind === 'settle' ? step.then : step);

/**
 * Why a call does not take the step, once the turn is locked to it (two refusals), or null. A route
 * to Ben is never refused: the lock narrows what the lead asks, never who sees the case.
 */
export function offStep(
  step: NextStep,
  name: string,
  args: Record<string, unknown>,
  effects: readonly LeadEffect[],
): string | null {
  if ((ALWAYS as readonly string[]).includes(name) && name !== 'send_message') return null;
  const target = asked(step);
  const ready = target.kind === 'ready' || target.kind === 'let_go_ready';
  if (name === 'transition')
    return ready || args.to_stage === 'not_serviceable'
      ? null
      : 'the turn is locked to its next step after two refusals, and that step is not ready';
  if (name === 'offer_call')
    return target.kind === 'offer_call'
      ? null
      : 'the turn is locked to its next step after two refusals, and that step is not the call offer';
  if (name !== 'send_message')
    return `the turn is locked to its next step after two refusals: ${name} is not part of it`;
  const text = typeof args.text === 'string' ? args.text : '';
  if (!text) return null;
  const asks = jobDetailAsks(text);
  const media = RE_MEDIA_ASK.test(text);
  const postcode = asks.some((q) => RE_POSTCODE_ASK.test(q));
  // A reminder of a question still open is never off the step: a reply that goes is better than
  // another refusal, and the lock is there to end refusal storms, not to choose between two good asks.
  const reminder = RE_REMINDER.test(text) && asks.length === 1 && !media && !postcode;
  if ((step.kind === 'settle' || reminder) && asks.length <= 1 && !media && !postcode) return null;
  switch (target.kind) {
    case 'ready':
    case 'let_go_ready':
      return asks.length || media ? 'the step is ready, so the reply asks nothing' : null;
    case 'ask_postcode':
      return asks.length !== 1 || !postcode || media
        ? 'the step is the postcode, asked plainly and on its own'
        : null;
    case 'ask_video':
      return !media || asks.some((q) => !RE_MEDIA_ASK.test(q))
        ? 'the step is the video ask, in a reply that asks nothing else'
        : null;
    case 'offer_call':
      return effects.some((e) => e.kind === 'offer_call') || asks.length === 0
        ? null
        : 'the step is the call offer: call offer_call and put its invitation in the reply, with no question about the job';
    case 'ask_field':
    case 'ask_hidden':
    case 'settle':
      return asks.length > 1 || media || postcode ? 'the step is one question about the job' : null;
  }
}
