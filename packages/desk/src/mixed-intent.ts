/**
 * Mixed intent (HAO-1988, part mixed-intent; rulebook S17). Pure: reads what the case router
 * already decided about one inbound turn and the sender's own open cases, writes nothing.
 *
 * A turn can carry an enquiry, a question and a booked job's business together. Each topic is bound
 * to one case the sender owns, or held; a side question is answered first, only from a source that
 * is trusted for the case it is bound to; then each bound job advances on its own skill (scoping,
 * quoted, job-day) and every other case is left alone; and the turn gets one outbound reply under
 * one key, so the gate never sends it twice. Nothing is ever guessed: a job, a location, an ETA or
 * cover that no trusted source holds is held and said to be checked, never answered.
 */

/** What a case is, for binding: the skill that would advance it. */
export type CaseKind = 'enquiry' | 'quoted' | 'booked' | 'done';

export const SKILL_OF: Readonly<Record<Exclude<CaseKind, 'done'>, 'scoping' | 'quoted' | 'job-day'>> = {
  enquiry: 'scoping',
  quoted: 'quoted',
  booked: 'job-day',
};

export interface OwnedCase {
  ref: string;
  kind: CaseKind;
  /** The case belongs to the sender (or their authorised account); a case that does not is never bound. */
  authorised: boolean;
}

export type TopicKind = 'question' | 'enquiry' | 'quote' | 'booking';

/** What a side question is about; `general` is a fact about the business that no case owns. */
export type SideSubject = 'location' | 'eta' | 'coverage' | 'price' | 'general';

export interface Topic {
  id: string;
  kind: TopicKind;
  /** The case the router's reading named for this topic, if it named one. */
  caseRef: string | null;
  /** A question's subject; absent on a topic that asks nothing. */
  subject?: SideSubject;
}

/** A fact the desk may state: read from a case's own record or a reviewed business row, with where it came from. */
export interface TrustedFact {
  /** The case it belongs to; null for a reviewed business fact that is true of every case. */
  caseRef: string | null;
  subject: SideSubject;
  value: string;
  source: string;
}

export type HoldReason = 'unauthorised' | 'ambiguous_case' | 'no_case' | 'no_trusted_source';

export interface Binding {
  topicId: string;
  caseRef: string | null;
  held: HoldReason | null;
}

export interface SideAnswer {
  topicId: string;
  caseRef: string | null;
  value: string;
  source: string;
}

export interface Advance {
  topicId: string;
  /** The case to advance; null opens a new enquiry. */
  caseRef: string | null;
  skill: 'scoping' | 'quoted' | 'job-day';
}

export interface MixedPlan {
  bindings: Binding[];
  /** Answered first, in the order asked. */
  sideAnswers: SideAnswer[];
  /** At most one per case. */
  advances: Advance[];
  /** Questions that were not answered and why: never a guessed answer. */
  holds: { topicId: string; reason: HoldReason }[];
  /** One key for the turn's one outbound reply; a second send under it is a duplicate. */
  replyKey: string;
}

const KIND_OF_TOPIC: Partial<Record<TopicKind, CaseKind>> = {
  enquiry: 'enquiry',
  quote: 'quoted',
  booking: 'booked',
};

function bind(topic: Topic, cases: readonly OwnedCase[]): Binding {
  const bound = (caseRef: string | null): Binding => ({ topicId: topic.id, caseRef, held: null });
  const held = (reason: HoldReason): Binding => ({ topicId: topic.id, caseRef: null, held: reason });
  const mine = cases.filter((c) => c.authorised);
  if (topic.caseRef) {
    const named = cases.find((c) => c.ref === topic.caseRef);
    return named?.authorised ? bound(named.ref) : held('unauthorised');
  }
  const wanted = KIND_OF_TOPIC[topic.kind];
  if (!wanted) {
    // A question with no named case is about a case only where exactly one can be; a business fact needs none.
    if (topic.subject === 'general') return bound(null);
    const live = mine.filter((c) => c.kind !== 'done');
    return live.length === 1 ? bound(live[0]!.ref) : held(live.length ? 'ambiguous_case' : 'no_case');
  }
  const fits = mine.filter((c) => c.kind === wanted);
  if (fits.length === 1) return bound(fits[0]!.ref);
  if (fits.length > 1) return held('ambiguous_case');
  // More work of a kind nothing open holds is a new enquiry, never a reason to guess another job's case.
  return topic.kind === 'enquiry' ? bound(null) : held('no_case');
}

export function planMixedTurn(input: {
  turnId: string;
  topics: readonly Topic[];
  cases: readonly OwnedCase[];
  facts: readonly TrustedFact[];
}): MixedPlan {
  const bindings = input.topics.map((t) => bind(t, input.cases));
  const sideAnswers: SideAnswer[] = [];
  const advances: Advance[] = [];
  const holds: MixedPlan['holds'] = [];
  input.topics.forEach((topic, i) => {
    const binding = bindings[i]!;
    if (binding.held) {
      holds.push({ topicId: topic.id, reason: binding.held });
      return;
    }
    if (topic.kind === 'question') {
      // Only this case's own record, or a fact true of every case: another job's facts are never read.
      const fact = input.facts.find(
        (f) => f.subject === topic.subject && (f.caseRef === null || f.caseRef === binding.caseRef),
      );
      if (fact)
        sideAnswers.push({
          topicId: topic.id,
          caseRef: binding.caseRef,
          value: fact.value,
          source: fact.source,
        });
      else holds.push({ topicId: topic.id, reason: 'no_trusted_source' });
      return;
    }
    const kind = KIND_OF_TOPIC[topic.kind]!;
    const done = advances.some(
      (a) => a.caseRef === binding.caseRef && (binding.caseRef !== null || a.skill === SKILL_OF[kind]),
    );
    if (!done)
      advances.push({
        topicId: topic.id,
        caseRef: binding.caseRef,
        skill: SKILL_OF[kind as Exclude<CaseKind, 'done'>],
      });
  });
  return { bindings, sideAnswers, advances, holds, replyKey: `mixed:${input.turnId}` };
}

/** What a held topic is told; none of them states a value. */
const HELD_WORDS: Readonly<Record<HoldReason, string>> = {
  unauthorised: "I can't see that job on your account, so I'll have Ben check and come back to you.",
  ambiguous_case: 'Which job is that about?',
  no_case: "I can't see a job for that yet, so I'll have Ben check and come back to you.",
  no_trusted_source: "I don't have that confirmed yet, so I'll check and come back to you.",
};

export interface OneReply {
  key: string;
  /** Side answers first, then held topics' words, then at most one ask. */
  parts: string[];
  text: string;
}

/**
 * The turn's one reply. `asks` is each advancing case's own next question from its skill (already
 * inside the ask limits); only the first goes out, and a "which job" question stands in for it, so
 * a reply never asks two things.
 */
export function oneReply(plan: MixedPlan, asks: Readonly<Record<string, string | null>>): OneReply {
  const answers = plan.sideAnswers.map((a) => a.value);
  const held = plan.holds.filter((h) => h.reason !== 'ambiguous_case').map((h) => HELD_WORDS[h.reason]);
  const ambiguous = plan.holds.some((h) => h.reason === 'ambiguous_case');
  const next = plan.advances.map((a) => asks[a.topicId] ?? null).find((q): q is string => !!q) ?? null;
  const ask = ambiguous ? HELD_WORDS.ambiguous_case : next;
  const parts = [...answers, ...held, ...(ask ? [ask] : [])];
  return { key: plan.replyKey, parts, text: parts.join(' ') };
}
