/**
 * Steps 2 and 3, checked by code: the continuity the reading said, and the lanes for the turn's
 * subjects from the lane registry, at most two (X31).
 */
import {
  answersOrHolds,
  dateQuestionMatch,
  hasNoLane,
  isTurnOf,
  lanesFor,
  lanesForScopingSubject,
  MAX_LANES,
  RE_DATE_QUESTION,
  SEND_NOTHING,
  type CaseFile,
  type Continuity,
  type HeldAsk,
  type Intent,
  type RouteContinuity,
  type Turn,
} from '@handy-os/desk';
import type { Subject, TurnKind } from './types';

/**
 * The lanes one subject needs at this stage. "Not ready yet, or more to follow" keeps the conversation's
 * current lane (the catalogue: "none, or the current lane"); a scoping subject, a further job or an
 * answer on the job in hand, keeps Scoping until the quote (lane-registry.ts `lanesForScopingSubject`).
 */
export function lanesOfAsk(file: CaseFile, intent: Intent, scoping: boolean): Subject[] {
  const lanes = scoping ? lanesForScopingSubject : lanesFor;
  if (intent === 'not_ready_or_more')
    return file.intent && file.intent !== 'not_ready_or_more' ? lanes(file.intent, file.stage) : [];
  return lanes(intent, file.stage);
}

/** The turn kinds that answer the job in hand: details in reply to our question, or a promise of more. */
const ANSWERS_THE_JOB: ReadonlySet<TurnKind> = new Set<TurnKind>(['answer', 'promise_of_more']);

/**
 * A turn the router routes to Scoping as a subject of its own (the catalogue: "Scoping, then Quoting
 * once ready"): a further job, or a turn answering the job in hand, which carries a photo or a video
 * (or follows one the desk has not yet answered), answers our question or promises more. A bare quote
 * request that only continues is not one.
 */
export function isScopingSubject(
  file: CaseFile,
  continuity: RouteContinuity,
  turn: Turn,
  turnKind: TurnKind | null,
  asks: ReadonlyArray<{ intent: Intent }>,
): boolean {
  if (continuity === 'further_job') return true;
  return (
    mediaUnanswered(file, turn) ||
    (!!turnKind && ANSWERS_THE_JOB.has(turnKind)) ||
    asks.some((a) => a.intent === 'not_ready_or_more')
  );
}

/** The turn carries media, or the sender's latest media came in on an earlier turn with no reply to them since (answer 92: Scoping describes and thanks for it). */
function mediaUnanswered(file: CaseFile, turn: Turn): boolean {
  if (turn.media.length) return true;
  const i = file.turns.findLastIndex(
    (t) =>
      t.direction === 'inbound' && t.partyId === turn.partyId && t.media.length > 0 && !isTurnOf(t, turn),
  );
  return (
    i >= 0 && !file.turns.slice(i + 1).some((t) => t.direction === 'outbound' && t.partyId === turn.partyId)
  );
}

/**
 * Step 3: the lanes for the turn's subjects, primary first, at most two. Each subject first gets its
 * leading lane in turn; room left after that goes to a subject's second lane (a quote request at
 * ready, a job in progress), so a second subject is never crowded out by the first one's second
 * lane. A subject that still gets only one of its lanes takes the one that answers or holds what it
 * is asked, where no other subject needs the lane it replaces and the subject's own words ask no date
 * question (`RE_DATE_QUESTION`), which the lane it keeps answers from the diary; the turn's `body` is
 * read for that (`dateQuestionMatch`) only where the words are none of the subject's own (blank, the
 * body itself, or the intent's name). A date question in another subject's half never stops it. A
 * subject none of whose lanes runs is held (X31); one the registry has no lane for is held as "no
 * lane" (Contract 3a). `first` are lanes a hook or the fallback put first; `scoping` is a turn read as
 * a scoping subject (`isScopingSubject`).
 */
export function fitLanes(
  file: CaseFile,
  asks: ReadonlyArray<{ intent: Intent; asked: string }>,
  first: readonly Subject[] = [],
  scoping = false,
  body = '',
): { lanes: Subject[]; held: HeldAsk[] } {
  const lanes: Subject[] = [];
  const held: HeldAsk[] = [];
  const add = (l: Subject) => {
    if (!lanes.includes(l) && lanes.length < MAX_LANES) lanes.push(l);
  };
  first.forEach(add);
  const needs = asks.map((a) => ({ ask: a, need: lanesOfAsk(file, a.intent, scoping) }));
  for (const { need } of needs) if (need[0] && !need.some((l) => lanes.includes(l))) add(need[0]);
  for (const { need } of needs) need.forEach(add);
  // A subject left room for only one of its lanes takes the one that answers or holds whatever it is
  // asked (lane-registry.ts `answersOrHolds`), in the place of a lane no other subject needs alone and
  // no hook put first. Otherwise the half is routed to a lane with nothing to say to it and is neither
  // answered nor held (answer 4): after acceptance, more work beside "will I need to turn the water
  // off before you arrive?" took Quoting and Scheduling, and the question went silent (29 Sep 2026).
  const asksADate = ({ intent, asked }: { intent: Intent; asked: string }) => {
    const own = asked.trim();
    const generic = !own || own === body.slice(0, 200).trim() || own === intent;
    return generic ? !!dateQuestionMatch(body) : RE_DATE_QUESTION.test(own);
  };
  const everyOneServed = (by: readonly Subject[]) =>
    needs.every(({ need }) => !need.length || need.some((l) => by.includes(l)));
  for (const { ask, need } of needs) {
    const answering = need.find((l) => answersOrHolds(l));
    if (!answering || lanes.includes(answering) || asksADate(ask)) continue;
    const swap = need.find(
      (l) =>
        lanes.includes(l) &&
        !first.includes(l) &&
        everyOneServed(lanes.map((x) => (x === l ? answering : x))),
    );
    if (swap) lanes[lanes.indexOf(swap)] = answering;
  }
  for (const { ask, need } of needs) {
    if (SEND_NOTHING.has(ask.intent))
      held.push({
        intent: ask.intent,
        asked: ask.asked,
        why: ask.intent === 'sales' ? 'sales' : 'not_a_customer',
      });
    else if (!need.length) {
      if (ask.intent !== 'not_ready_or_more' && hasNoLane(ask.intent, file.stage))
        held.push({ intent: ask.intent, asked: ask.asked, why: 'no_lane' });
    } else if (!need.some((l) => lanes.includes(l)))
      held.push({ intent: ask.intent, asked: ask.asked, why: 'third_subject' });
  }
  return { lanes, held };
}

/** Step 2, checked by code: a reading of "continue" that names another intent is a shift, and a conversation with no intent yet is a new job. */
export function continuityOf(file: CaseFile, said: Continuity, intent: Intent | null): RouteContinuity {
  if (!file.intent) return 'new_job';
  if (said === 'further_job') return 'further_job';
  if (!intent || intent === 'not_ready_or_more' || intent === file.intent) return 'continue';
  return 'shift';
}
