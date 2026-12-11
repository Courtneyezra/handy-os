/**
 * The one next step of a scoping turn, worked out in code (the architecture check's gap 2, 30 Oct
 * 2026). Code already knew what comes next (what the gate still needs, whether the call or the video
 * ask is due, whether the postcode is, the one question after it), but handed it to the lead as
 * advice and enforced it only by refusal, so a turn could run out of tries with the customer left
 * with nothing (golden 03 door planing: eight refusals at the postcode, held with no reply). Now
 * the step goes on one line at the top of the case, every refusal names it, and after two refusals
 * `offStep` restricts the question shape, allowing a single job question for field steps and a
 * single-question reminder for any step. The lead still words it, and still answers what the
 * customer said first.
 *
 * The order: the call when it is due (rulings 258, 266, 270), then the one video ask (rulings 265,
 * 282; never once scoping is done with the postcode in, or the question after it answered: it never
 * holds up the quote, though it takes the hidden price detail's place), then a question still open,
 * then what the gate still needs, then the hidden price detail (ruling 268), then the postcode on its
 * own (ruling 264), then ready (rulings 3, 268). A step that
 * would ask nothing more lets go what cannot be had and moves the case to ready. The question budget
 * never holds back the postcode, which ready needs: with the budget spent and no postcode yet, what is
 * still open is let go unless ready requires it (`questionRequiredForReady`); an unanswered required
 * question stays open for a reminder. A spent budget makes the call the step only where code can tell
 * it helps (`callWantedFirst`). Otherwise the postcode is the step. The postcode ask
 * invites whose place it is only while the case does not say; code decides that, not the lead.
 *
 * Ahead of all of these, work a landlord has said is not at the home they let asks for its postcode.
 *
 * Null outside scoping, on a nudge or a released question, and, but for that postcode ask, before the
 * job has a category (finding out what it is stays the lead's). Pure: it reads the case.
 */
import type { LeadTool, StateConfigEntry } from '@handy-os/contracts';
import type { GateMissingField } from '@handy-os/domain';
import { contentWords } from '@handy-os/desk';
import { answersRepairPrice } from '@handy-os/quoting';
import { hiddenDetailWords, hiddenDetailsOpen, type HiddenDetail } from '../tools/lead/hidden-details';
import { RE_REMINDER, type OpenQuestion } from '../tools/lead/questions';
import {
  FRAMING_WORDS,
  NOT_KNOWN,
  RE_MEDIA_ASK,
  briefHasPostcode,
  callDue,
  callWantedFirst,
  caseQuestionBudget,
  jobDetailAsks,
  letGoQuestions,
  mediaAnsweredAt,
  nameAskDue,
  photoDue,
  postcodeInviteDue,
  questionAfterPostcode,
  questionRequiredForReady,
  reopenUnaskable,
  scopingStillNeeded,
  unansweredQuestions,
} from '../tools/lead/tools';
import type { LeadCase, LeadEffect, LeadTrigger } from '../tools/lead/types';

// They live beside send_message, which refuses a postcode ask while the video ask is due; the prompt reads them here.
export { callDue, photoDue } from '../tools/lead/tools';

export type NextStep =
  | { kind: 'offer_call' }
  /** `shots`: what to film for this job, in plain words (`videoShots`). */
  | { kind: 'ask_video'; shots: string; emailTo?: string }
  /** `letGo`: the question budget is spent, so a question their message does not answer is let go, never reminded. */
  | { kind: 'settle'; question: OpenQuestion; then: NextStep; letGo?: boolean }
  | { kind: 'ask_field'; field: Pick<GateMissingField, 'key' | 'label'> }
  | { kind: 'ask_hidden'; detail: HiddenDetail }
  /** `invite`: nothing on the case says whose place it is and it was never invited, so the ask leaves room to say it. */
  /** `letGo`: what the gate still needs with the question budget spent, recorded as not known before the ask. */
  /** `name`: nobody has given a name, so the one question also asks what to put the quote under (HAO-651). */
  | { kind: 'ask_postcode'; invite: boolean; letGo?: string[]; name?: boolean }
  /** `name`: the postcode is in and nobody has given a name, so the price-on-its-way reply asks for it too; the quote never waits. */
  | { kind: 'let_go_ready'; keys: string[]; name?: true }
  | { kind: 'ready'; name?: true };

/**
 * What to film for each kind of work, in plain words a customer can follow (the founder, 26 Nov 2026:
 * "a quick video of the wall it's going on, talking us through it" left a customer mounting a TV
 * unsure what we wanted). Named for the job, so the ask says what to show and not only "the job".
 */
export const VIDEO_SHOTS: Readonly<Record<string, string>> = {
  tap_replacement: 'the tap, and the pipes under the sink with the cupboard cleared',
  shelving: 'the wall the shelves are going on, from far enough back to see all of it',
  fence_repair: 'the damaged panels and the posts either side, from both sides if you can',
  decking: 'the whole area, then the boards and the frame underneath close up',
  door_repair: 'the door opening and closing, and close up where it catches or is broken',
  extractor_fan: 'the fan and the wall or ceiling around it, and where it switches on',
  plaster_repair: 'the damaged patch close up, then from further back so we can see the size',
  sealant: 'the whole run of sealant, close up along its length',
  tv_mounting:
    "the wall it's going on, from far enough back to see the whole wall, and the sockets and any cables near it",
  flat_pack: "the boxes with their labels, and the space it's going in",
  painting: 'each room or wall to be painted, slowly all the way round',
  curtain_poles: 'the window and the wall above it, end to end',
  garden_building:
    "the base it's going on, from far enough back to see all of it, and the boxes if you have them",
  door_fitting: 'the door frame, and the old door if there is one',
};

/** The shots for the case's job, or a plain fallback for work with none named. */
export function videoShots(c: Pick<LeadCase, 'brief'>): string {
  return VIDEO_SHOTS[c.brief.category ?? ''] ?? 'the job and the area around it';
}

/**
 * Where a texting customer sends their video: a text reaches the business's UK number with no photo
 * or video on it (a long code takes no MMS), so it comes by email to their desk address.
 */
const videoEmailTo = (c: Pick<LeadCase, 'channel' | 'deskEmail'>): string | undefined =>
  c.channel === 'sms' ? c.deskEmail : undefined;

const emailedWords = (to: string | undefined): string =>
  to ? `, emailed to ${to} since a text cannot carry it to us, with the address written out in full` : '';

/** How a video ask says where the video goes, when the channel cannot carry it; empty when it can. */
export const emailedTo = (c: Pick<LeadCase, 'channel' | 'deskEmail'>): string =>
  emailedWords(videoEmailTo(c));

/** A call can still be offered on this case: for the budget's end, not only when call-first makes it due. */
const callStillOffered = (c: LeadCase) =>
  !!c.callFirst && c.workingHours && !c.callOffered && !c.prefersText && !c.spokeToPerson && !c.callDeclined;

/** A landlord replying about a repair price still being chased: code neither scopes nor nudges it. */
export const repairPriceReply = (c: LeadCase): boolean =>
  !!c.landlordRepairs &&
  answersRepairPrice(c.landlordRepairs, [c.location, String(c.brief.fields.postcode?.value ?? '')]);

/** The case's next step, or null where the lead keeps the choice. */
export function nextStep(c: LeadCase, trigger: LeadTrigger, config: StateConfigEntry): NextStep | null {
  if (c.state !== 'chat_scoping' || repairPriceReply(c)) return null;
  if (trigger === 'scoped') return { kind: 'ready', ...readyName(c) };
  if (trigger !== 'inbound') return null;
  // Asked on the turn they say it, ahead of scoping and the video: the case has no place to price.
  if (c.workElsewhere) return { kind: 'ask_postcode', invite: false };
  if (!c.brief.category || !c.brief.fields.job_type) return null;
  const ctx = { leadCase: c, config };
  const reopened = c.brief.reopened?.fields ?? [];
  if (reopened.length) {
    const missing = reopened.filter((f) => c.brief.fields[f.key] === undefined);
    if (!missing.length) return { kind: 'ready', ...readyName(c) };
    return reopenUnaskable(ctx)
      ? { kind: 'let_go_ready', keys: missing.map((f) => f.key), ...readyName(c) }
      : { kind: 'ask_field', field: missing[0]! };
  }
  if (callDue(c)) return { kind: 'offer_call' };
  // The media ask never holds up the quote (ruling 282): once scoping is done and the postcode is in,
  // or the one question after the postcode is answered (ruling 268), the quote is drafted without it.
  const quoteNext =
    (briefHasPostcode(c) && scopingStillNeeded(c).length === 0) || !!questionAfterPostcode(c)?.answered;
  const settled = afterQuestions(c, config);
  // Where the hidden price detail would be the one question before the quote, the video ask takes
  // its place and holds the quote no longer (`hiddenDetailsOpen`). Live runs of scenarios 204 and 220
  // on main, 6 Dec 2026: an answer that finished scoping mid-turn turned the video ask into the valve.
  if (photoDue(c) && (!quoteNext || settled.kind === 'ask_hidden')) {
    const emailTo = videoEmailTo(c);
    return { kind: 'ask_video', shots: videoShots(c), ...(emailTo ? { emailTo } : {}) };
  }
  const open = unansweredQuestions(c)[0];
  if (!open) return settled;
  const spent = c.questionsAsked >= caseQuestionBudget(c, config) && !questionRequiredForReady(c, open);
  return { kind: 'settle', question: open, then: settled, ...(spent ? { letGo: true } : {}) };
}

/**
 * What the gate still needs that a question asked before the photo or video ask they answered was
 * about: read from what they sent, or let go as not known, on this turn (`letGo` in questions.ts), so
 * never the next ask. A field is taken to be the question's when they share a word of its label.
 */
function readFromMedia(c: LeadCase, needed: GateMissingField[]): GateMissingField[] {
  const at = mediaAnsweredAt(c.thread);
  if (at === null) return [];
  const asked = letGoQuestions(c)
    .filter((q) => q.lastAsked < at)
    .map((q) => contentWords(q.text));
  return needed.filter((f) => {
    const label = [...contentWords(f.label)].filter((w) => !FRAMING_WORDS.has(w));
    return f.evidence !== 'photo' && asked.some((words) => label.some((w) => words.has(w)));
  });
}

/** The step once the open questions are settled: what the gate still needs, the hidden detail, the postcode, ready. */
function afterQuestions(c: LeadCase, config: StateConfigEntry): NextStep {
  const gateNeeds = scopingStillNeeded(c);
  const fromMedia = readFromMedia(c, gateNeeds);
  const needed = gateNeeds.filter((f) => !fromMedia.includes(f));
  const afterPostcode = questionAfterPostcode(c);
  const budgetSpent = c.questionsAsked >= caseQuestionBudget(c, config);
  if (needed.length) {
    if (afterPostcode?.answered)
      return { kind: 'let_go_ready', keys: needed.map((f) => f.key), ...nameFlag(c) };
    if (budgetSpent) {
      if (callStillOffered(c) && callWantedFirst(c)) return { kind: 'offer_call' };
      // Ready needs the postcode, which the budget never holds back (the sweep of 5 Nov 2026, s015).
      const keys = needed.map((f) => f.key);
      return briefHasPostcode(c)
        ? { kind: 'let_go_ready', keys, ...nameFlag(c) }
        : { kind: 'ask_postcode', invite: postcodeInviteDue(c), letGo: keys, ...nameFlag(c) };
    }
    // A field a photo settles is the one media ask, made once (photoDue); in words, ask the rest first.
    const field = needed.find((f) => f.evidence !== 'photo') ?? needed[0]!;
    return { kind: 'ask_field', field };
  }
  const hidden = hiddenDetailsOpen(c)[0];
  const postcode = briefHasPostcode(c);
  if (hidden && !budgetSpent && !afterPostcode) return { kind: 'ask_hidden', detail: hidden };
  if (!postcode) return { kind: 'ask_postcode', invite: postcodeInviteDue(c), ...nameFlag(c) };
  return { kind: 'ready', ...nameFlag(c) };
}

const nameAtReady = (name?: boolean): string =>
  name
    ? ', and add one short question for the first name to put the quote under (for example "What name should we put it under?"); the quote never waits for it, so if they do not give it, never ask again'
    : '';

/** The name flag for a ready step: only once the postcode is in, as no postcode ask is then coming. */
const readyName = (c: LeadCase): { name?: true } => (briefHasPostcode(c) ? nameFlag(c) : {});

const nameFlag = (c: LeadCase): { name?: true } => (nameAskDue(c) ? { name: true } : {});

const postcodeAskWords = (invite: boolean, name = false): string =>
  name
    ? `ask in one sentence of your own, as one question, for the postcode of the job and the first name to put the quote under (for example "What's the postcode for the job, and what name should we put the quote under?"), with no other question beside it${invite ? ', worded so it also leaves room to say whether it is their own home or one they rent out or manage' : ', and nothing about whose place it is: the case already says'}; the quote never waits for the name, so if they give the postcode and not the name, carry on and never ask for it again`
    : invite
      ? 'ask for the postcode on its own, in one sentence of your own that also leaves room to say whether it is their own home or one they rent out or manage, with no other question beside it'
      : 'ask for the postcode of the job plainly and on its own, in your own words, with no other question beside it and nothing about whose place it is: the case already says';

/** The step as the case names it to the lead: what to do, in one line. */
export function nextStepWords(step: NextStep): string {
  switch (step.kind) {
    case 'offer_call':
      return "offer the call with offer_call, its invitation as the reply's last bubble, with no question about the job beside it";
    case 'ask_video':
      return `ask once for a short video of ${step.shots}, with them talking us through it${emailedWords(step.emailTo)}, and say it's so we can price it without a visit (a photo only for a label, a serial plate or a single measurement), as a light request, in a reply that asks nothing else`;
    case 'settle':
      return step.letGo
        ? `the question budget is spent, so ${step.question.id} (${JSON.stringify(step.question.text)}) is not asked again: record what their messages say of it, or its detail as "${NOT_KNOWN}" at confidence 0.9 from the customer's latest message, settle it with update_brief settled_questions, then ${nextStepWords(step.then)}`
        : `if their latest message answers ${step.question.id} (${JSON.stringify(step.question.text)}), settle it with update_brief settled_questions, then ${nextStepWords(step.then)}; if it does not, remind them of it once ("Just checking, ...") and ask nothing else`;
    case 'ask_field':
      return `ask about ${step.field.key} (${step.field.label}), one question, unless their latest message gives it; then ask about the next detail scoping still needs`;
    case 'ask_hidden':
      return `ask once about the hidden price detail ${hiddenDetailWords(step.detail)}, unless their latest message says it; it never holds the quote`;
    case 'ask_postcode':
      return (
        (step.letGo?.length
          ? `the question budget is spent, so first record ${step.letGo.join(', ')} as "${NOT_KNOWN}" with update_brief at confidence 0.9 from the customer's latest message, for the handyman to check on arrival; then `
          : '') + postcodeAskWords(step.invite, step.name)
      );
    case 'let_go_ready':
      return `ask nothing more: record ${step.keys.join(', ')} as "${NOT_KNOWN}" with update_brief at confidence 0.9 from the customer's latest message, for the handyman to check on arrival, then move the case to ready with transition and tell them you'll get their price over${nameAtReady(step.name)}`;
    case 'ready':
      return `ask nothing more about the job: move the case to ready with transition and tell them you'll get their price over${nameAtReady(step.name)}`;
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
  if (
    (step.kind === 'settle' || reminder) &&
    !(step.kind === 'settle' && step.letGo) &&
    asks.length <= 1 &&
    !media &&
    (!postcode || (step.kind === 'settle' && RE_POSTCODE_ASK.test(step.question.text)))
  )
    return null;
  switch (target.kind) {
    case 'ready':
    case 'let_go_ready':
      return asks.length || media ? 'the step is ready, so the reply asks nothing about the job' : null;
    case 'ask_postcode':
      return asks.length !== 1 || !postcode || media
        ? 'the step is the postcode, asked plainly and on its own'
        : null;
    case 'ask_video':
      return !media || asks.length ? 'the step is the video ask, in a reply that asks nothing else' : null;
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
