/**
 * The scoping suite's free gate tier: each fixture played through the real lead binding
 * (`leadScopingAgent`: the turn loop, the tools and their guards, the extraction pass, the projection
 * into the brief) with a scripted model that reads the fixture right. Label mode plays the label
 * straight into the graders and so exercises no code; here the label only decides what the scripted
 * model says, and everything between what it says and the trial the graders read is the code that
 * runs live. A regression in that code fails a fixture here, with no key and nothing spent.
 *
 * What the scripted desk does, from the fixture's own label and thread alone:
 *
 *   reply      one reply a customer turn: the fixture's own desk line that answered that message,
 *              when there is one, else a short thanks with no question. A line a guard refuses is
 *              put right as a model would, by reading the refusal and sending less: the line's
 *              questions alone (each from its last clause), then a plain thanks. Never a price.
 *   call       when the label expects the call by turn N, `offer_call` on the first turn at or before
 *              N the tool allows it (never the first reply, never after a call), in working hours or
 *              for the next working morning as the case says, and the reply carries the tool's own
 *              wording, so the binding sees the invitation delivered.
 *   brief      the extraction specialist (`EXTRACTION_SYSTEM`) answers with the label's fields and
 *              notes, each stated on the message whose words (or photo) state it, or the last
 *              customer message, and only once that message is on the thread the turn reads. The basis
 *              is how the message gives it: a photo's description alone is `photo`, a hedge ("I
 *              think", "about") on a fact the label holds at 0.7 or under is `hedged`, else `said`.
 *              The confidence is the binding's own number for the basis, never the label's.
 *   category   the extraction's category pick answers with the fixture's category.
 *
 * The loop's own rounds record no brief: the extraction pass is the brief's one source here, so the
 * update_brief the graders read is the one the binding wrote from it, through update_brief's guards.
 */
import { EXTRACTION_SYSTEM, FakeModelClient } from '@handy-os/agents';
import type { AgentUnderTest, RecordedTools, ScopingFixture } from '@handy-os/evals';
import { leadScopingAgent, leadThreadOf } from './lead';

/**
 * Fixtures an ideal scripted reader cannot pass through the binding as it stands, by id, with why.
 * The gate tier's test asserts these, and only these, fail.
 */
export const SCRIPTED_SCOPING_UNPLAYABLE: Record<string, string> = {};

type Value = string | number | boolean;
type Basis = 'said' | 'hedged' | 'photo';

/** One message as the binding numbers the thread it plays: a call transcript is spliced in as lead.ts does. */
interface Played {
  n: number;
  from: string;
  text: string;
  media: string[];
}

/** One fact of the label, where the thread states it and how. */
interface Fact {
  key: string;
  value: Value;
  note: boolean;
  message: number;
  basis: Basis;
}

/** What the scripted desk does on one customer (or call) turn. */
interface TurnPlan {
  /** The number of the turn's own message: the last one on the thread the turn reads. */
  upTo: number;
  /** The fixture's desk line that answered this message, if it has one. */
  line: string | null;
  last: boolean;
  offer: 'now' | 'next_working_morning' | null;
}

const ACK = 'Thanks for that.';
const CLOSING = 'Thanks, that is really helpful.';
const FALLBACK = 'Thanks, noted.';

/**
 * The thread in the order and numbering `leadScopingAgent` plays it: the call transcript after the
 * enquiry, or first when there is no customer message (a voicemail). Kept in step with lead.ts.
 */
export function playedThread(fixture: ScopingFixture): Played[] {
  const all = leadThreadOf(fixture.thread).map((m) => ({
    n: m.n,
    from: m.from as string,
    text: m.text,
    media: m.media.map((x) => x.id),
  }));
  if (fixture.call_transcript) {
    const enquiry = all.findIndex((m) => m.from === 'customer');
    all.splice(enquiry + 1, 0, { n: 0, from: 'call', text: fixture.call_transcript, media: [] });
    all.forEach((m, i) => {
      m.n = i + 1;
    });
  }
  return all;
}

const STOP = new Set(
  'a an the and or of in to is it its my on for with at by be are this that i you we your our there not'.split(
    ' ',
  ),
);
/** Key words that name no particular fact: every brief has them. */
const GENERIC_KEY_WORDS = new Set(['job', 'type', 'customer', 'supplies', 'count', 'ft', 'condition']);
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const RE_HEDGE = /\b(?:i think|probably|about|roughly|around|maybe|approx\w*)\b/i;
const RE_QUESTION = /[^.?!]*\?/g;

const stem = (word: string) => word.replace(/ves$/, 'f').replace(/(?<=..)e?s$/, '');
const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOP.has(w))
    .map(stem);

function valueWords(value: Value): string[] {
  if (typeof value === 'boolean') return [];
  if (typeof value === 'number')
    return [String(value), ...(NUMBER_WORDS[value] ? [NUMBER_WORDS[value]] : [])];
  return wordsOf(value);
}

const keyWords = (key: string) => wordsOf(key.replace(/_/g, ' ')).filter((w) => !GENERIC_KEY_WORDS.has(w));
const overlap = (want: string[], text: string) => {
  const have = new Set(wordsOf(text));
  return want.filter((w) => have.has(w)).length;
};

/**
 * Where the thread states a fact: the evidence message whose words (or photo) carry most of the
 * value; else the answer to a desk question that names it; else the latest message naming the key;
 * else the last customer or call message.
 */
function locate(
  key: string,
  value: Value,
  minConfidence: number,
  thread: Played[],
  describe: (media: string) => string,
): { message: number; basis: Basis } {
  const evidence = thread.filter((m) => m.from === 'customer' || m.from === 'call' || m.from === 'ben');
  const basisOf = (m: Played, fromPhoto: boolean): Basis =>
    fromPhoto ? 'photo' : minConfidence <= 0.7 && RE_HEDGE.test(m.text) ? 'hedged' : 'said';
  const words = valueWords(value);
  let best: { m: Played; score: number; photo: boolean } | null = null;
  for (const m of evidence) {
    const said = overlap(words, m.text);
    const shown = overlap(words, m.media.map(describe).join(' '));
    const score = Math.max(said, shown);
    if (score > 0 && (!best || score > best.score)) best = { m, score, photo: said === 0 };
  }
  if (best) return { message: best.m.n, basis: basisOf(best.m, best.photo) };
  const named = [...words, ...keyWords(key)];
  for (const [i, m] of thread.entries()) {
    if (m.from !== 'agent' || !(m.text.match(RE_QUESTION) ?? []).some((q) => overlap(named, q) > 0)) continue;
    const answer = thread.slice(i + 1).find((x) => evidence.includes(x));
    if (answer) return { message: answer.n, basis: basisOf(answer, false) };
  }
  // A yes or no is settled by the latest message that names what it is about.
  const mentioned = evidence.findLast((m) => overlap(keyWords(key), m.text) > 0);
  if (mentioned) return { message: mentioned.n, basis: basisOf(mentioned, false) };
  const last = evidence.at(-1)!;
  return { message: last.n, basis: basisOf(last, false) };
}

/** The label's facts, each placed on the thread as the binding numbers it. */
export function labelFacts(fixture: ScopingFixture, tools: RecordedTools): Fact[] {
  const thread = playedThread(fixture);
  const describe = (media: string) =>
    tools.mediaAnalysis.items.find((i) => i.media === media)?.description ?? '';
  const fact = (key: string, value: Value, min: number, note: boolean): Fact => ({
    key,
    value,
    note,
    ...locate(key, value, min, thread, describe),
  });
  return [
    ...Object.entries(fixture.expected_brief.fields).map(([key, f]) =>
      fact(key, f.value as Value, f.min_confidence, false),
    ),
    ...fixture.expected_brief.notes.map((f) => fact(f.fact, f.value as Value, f.min_confidence, true)),
  ];
}

/** The scripted desk's turns, one for each customer or call message the binding plays. */
export function turnPlans(fixture: ScopingFixture): TurnPlan[] {
  const thread = playedThread(fixture);
  const setup = fixture.case_setup;
  const by = fixture.expected_actions.offer_call_at_or_before_turn;
  // The desk line that answered each customer message, in the fixture's own order.
  const lines = fixture.thread.flatMap((m, i) => {
    if (m.from !== 'customer') return [];
    const next = fixture.thread[i + 1];
    return [next?.from === 'agent' ? next.text : null];
  });
  const plans: TurnPlan[] = [];
  let customers = 0;
  let offered = false;
  for (const [i, m] of thread.entries()) {
    if (m.from !== 'customer' && m.from !== 'call') continue;
    const sofar = thread.slice(0, i + 1);
    const turn = plans.length + 1;
    // offer_call's own rules: never the first reply, never once they have spoken to a person.
    const offer =
      by !== undefined &&
      !offered &&
      turn <= by &&
      !(setup?.prefers_text ?? false) &&
      !(setup?.call_offered ?? false) &&
      sofar.some((x) => x.from !== 'customer') &&
      !sofar.some((x) => x.from === 'call');
    if (offer) offered = true;
    plans.push({
      upTo: m.n,
      line: m.from === 'customer' ? (lines[customers++] ?? null) : null,
      last: false,
      offer: offer ? ((setup?.working_hours ?? true) ? 'now' : 'next_working_morning') : null,
    });
  }
  if (plans.length) plans.at(-1)!.last = true;
  return plans;
}

/** A desk line's questions alone, each from its last clause: what is left when the rest is refused. */
function questionsOnly(line: string): string | null {
  const questions = (line.match(RE_QUESTION) ?? []).map((q) => {
    const clause = q
      .split(/[;,:]\s+(?=[a-z])/i)
      .at(-1)!
      .trim();
    return clause.charAt(0).toUpperCase() + clause.slice(1);
  });
  return questions.length ? `Thanks. ${questions.join(' ')}` : null;
}

/** The replies the desk tries on a turn, in order, the first a guard lets through going. */
function candidates(plan: TurnPlan): string[] {
  const base = plan.line ?? (plan.last ? CLOSING : ACK);
  const out = [base, questionsOnly(base), FALLBACK].filter((t): t is string => !!t);
  return [...new Set(out)];
}

/** The thread's highest message number in what the extraction is shown. */
function lastMessageIn(user: string): number {
  const thread = user.split('The thread (')[1] ?? '';
  let max = 0;
  for (const match of thread.matchAll(/^(\d+)\. /gm)) max = Math.max(max, Number(match[1]));
  return max;
}

type ToolResults = { role: 'tool_results'; results: { content: string; isError?: boolean }[] };
type Call = { name: string; input: Record<string, unknown> };

/** The scripted model for one play of a fixture: a lead that talks, a specialist that reads the label. */
export function scriptedScopingClient(fixture: ScopingFixture, tools: RecordedTools): FakeModelClient {
  const plans = turnPlans(fixture);
  const facts = labelFacts(fixture, tools);
  let turn = 0;
  // The turn's progress: what it asked for last, the call wording, the replies still to try.
  let pending: string[] = [];
  let wording: string | null = null;
  let tries: string[] = [];
  let staged = false;
  const final = (rationale: string) => ({
    final: { rationale, outcome: staged ? 'replied' : 'silent', declined: false },
  });
  const send = (): { tools: Call[] } | ReturnType<typeof final> => {
    const text = tries.shift();
    if (text === undefined) return final('every reply was refused');
    pending = ['send_message'];
    return {
      tools: [
        { name: 'send_message', input: { text: wording ? `${text}\n\n${wording}` : text, template: null } },
      ],
    };
  };
  return new FakeModelClient({
    lead: ({ messages }) => {
      if (!messages || messages.length <= 1) {
        const plan = plans[turn++];
        if (!plan) return final('no turn of the fixture is left to play');
        pending = [];
        wording = null;
        staged = false;
        tries = candidates(plan);
        if (plan.offer) {
          pending = ['offer_call'];
          return { tools: [{ name: 'offer_call', input: { when: plan.offer } }] };
        }
        return send();
      }
      const last = messages.at(-1) as ToolResults | undefined;
      const results = last?.role === 'tool_results' ? last.results : [];
      results.forEach((r, i) => {
        const refused = r.content.startsWith('refused:');
        if (pending[i] === 'offer_call' && !refused)
          wording = (JSON.parse(r.content) as { wording?: string }).wording ?? null;
        if (pending[i] === 'send_message' && !refused) staged = true;
      });
      if (staged) return final('replied to the turn');
      return send();
    },
    specialist: ({ system, user }) => {
      if (system !== EXTRACTION_SYSTEM) return { error: 'the scripted model answers only the extraction' };
      if (user.startsWith('Choose the job category')) return { category: fixture.category };
      const seen = facts.filter((f) => f.message <= lastMessageIn(user));
      const note = (f: Fact) => ({ fact: f.key, value: f.value, basis: f.basis, message: f.message });
      return {
        statements: seen.map((f) => ({
          message: f.message,
          fact: `${f.key}: ${String(f.value)}`,
          kind: 'job_detail',
          recorded_as: f.note ? `note ${f.key}` : `field ${f.key}`,
        })),
        fields: seen
          .filter((f) => !f.note)
          .map((f) => ({ key: f.key, value: f.value, basis: f.basis, message: f.message })),
        flags: seen.filter((f) => f.note && typeof f.value === 'boolean').map(note),
        counts: seen.filter((f) => f.note && typeof f.value === 'number').map(note),
        terms: seen.filter((f) => f.note && typeof f.value === 'string').map(note),
      };
    },
  });
}

/** The scoping suite's gate tier: each fixture through the real lead binding, read right by a script. */
export function scriptedScopingAgent(tools: RecordedTools): AgentUnderTest<ScopingFixture> {
  return (fixture, context) => {
    const client = scriptedScopingClient(fixture, tools);
    return leadScopingAgent(() => client, tools)(fixture, context);
  };
}
