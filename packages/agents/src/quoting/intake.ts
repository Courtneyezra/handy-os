import { rethrowObsoleteWork } from '../currentness';
/**
 * The Quoting specialist. Once a job is scoped it turns the whole thread into quote lines: one for
 * every job the customer described, each with the assumptions and what is not included, and no
 * figure. The pricing engine prices those lines through the one price writer, and the draft waits
 * for the assigned handyman. Nothing here writes a price or a sentence for the customer.
 *
 * The intake is one structured call, then at most one more. The second names any job the
 * conversation's own job list, or on a re-price the quote she has, still has that no line covers
 * (job-coverage.ts). A job still uncovered after that becomes a line in the words it was named in,
 * flagged for the handyman. A line the second look dropped is kept.
 *
 * Before that draft, when the intake named more than one job or the customer is still sending, the
 * desk asks once whether that is everything (answer 187). The draft follows the reply, or two quiet
 * hours on the clock. A turn that cannot carry a question records the ask and does not put one in
 * the reply.
 *
 * The lane runs only when a drafter is handed in. Drafting is not a tool: the servers are
 * read-only, and the price is written only by the quoting package.
 */
import { z } from 'zod';
import { PRICE_BOTH_MARK } from './quote-agent';
import { jobListState } from './job-list';
import { assumedFieldAssumptions, fromDescriptionAssumptions } from '../turn/desk-case';
import { JOB_CATEGORIES, subcategoriesFor } from '@handy-os/contracts';
import { FILING_GUIDE } from './filing';
import {
  JOB_LIST_SUBJECT,
  regulatedLineFor,
  regulatedMatch,
  ask,
  quoterReopensSpent,
  reopenAnswers,
  scopedReady,
  recordedScope,
  isTurnOf,
  messagesOf,
  turnsAsRead,
  type CaseFile,
  type Fact,
  type CaseFileDeps,
  type Party,
  type Proposal,
  type SpecialistReturn,
  type Turn,
  passStillHolds,
  quoteReadiness,
} from '@handy-os/desk';
import type { IntakeLine } from '@handy-os/quoting';
import { SPECIALIST_MODEL, type ModelClient } from '../models/clients';
import { traceSpecialist } from '../trace-views';
import { jobPhrasesOf, jobWords, jobsNamed, lineCovers, lineTitleFor, lostLines } from '../job-coverage';
import { ToolConnection, isRefusal } from '../tools/connection';
import { laneSharedContext } from '../tools/shared-server';
import { frozenCopy } from '../tools/servers';

/** A `missing` label saying the work is not the quote's: withdrawn or excluded. */
const RE_WITHDRAWN = /\b(?:withdrawn|withdrew|no longer|not wanted|cancel(?:l?ed)?|dropped)\b/i;

const RE_EXCLUDED_WORK = /^(?:gas or asbestos|excluded):\s*\S/i;

/** A quote has gone out: the lane does not draft another, and a question about it is not answered here. */
export const SENT_STAGES: ReadonlySet<string> = new Set(['quoted', 'accepted', 'booked', 'done']);

export const intakeOutputSchema = z.object({
  lines: z
    .array(
      z.object({
        title: z.string().min(1).max(400),
        category: z.enum(JOB_CATEGORIES).nullable(),
        /** The keys of the sub-categories of that category the work names; none when only the category fits. */
        subcategories: z.array(z.string()).max(8).optional(),
        qty: z.number().int().min(1).max(99),
        detail: z.string().max(1000).nullable(),
        assumptions: z.array(z.string().min(1).max(400)).max(12),
        notIncluded: z.array(z.string().min(1).max(400)).max(12),
        /** The other way, when the customer asked for the price of two ways of this job and keeps one. */
        priceBoth: z.string().min(1).max(300).nullable().optional(),
      }),
    )
    .min(1)
    .max(16),
  /** Work the customer asked for that is not a line: withdrawn or excluded. Never a figure. */
  missing: z.array(z.string().min(1).max(300)).max(12),
});
export type IntakeOutput = z.infer<typeof intakeOutputSchema>;

const clamp = (s: string, n: number): string => {
  const t = s.trim();
  return t.length <= n ? t : `${t.slice(0, n - 1).trimEnd()}…`;
};

/**
 * The lengths the prompt asks for, applied after the parse so a long answer is trimmed, never lost.
 * Every line is kept: a line cut here would be a job the customer described dropped from the quote.
 */
export function clampIntake(out: IntakeOutput): IntakeOutput {
  return {
    missing: out.missing.map((m) => clamp(m, 300)),
    lines: out.lines.map((l) => ({
      title: clamp(l.title, 120),
      category: l.category,
      subcategories: l.category ? subcategoriesFor(l.category, l.subcategories) : [],
      qty: l.qty,
      detail: l.detail ? clamp(l.detail, 160) : null,
      assumptions: l.assumptions.map((a) => clamp(a, 120)).slice(0, 4),
      notIncluded: l.notIncluded.map((n) => clamp(n, 80)).slice(0, 4),
      priceBoth: l.priceBoth ? clamp(l.priceBoth, 120) : null,
    })),
  };
}

function withoutRegulatedWork(out: IntakeOutput, named: readonly string[] = []): IntakeOutput {
  return {
    ...out,
    missing: [
      ...new Set([
        ...out.missing,
        ...[...named, ...out.lines.map((line) => `${line.title} ${line.detail ?? ''}`)]
          .filter((work) => regulatedMatch(work))
          .map((work) => `gas or asbestos: ${work}`),
      ]),
    ],
    lines: out.lines.filter((line) => !regulatedMatch(`${line.title} ${line.detail ?? ''}`)),
  };
}

function taskTitleCovers(title: string, job: string): boolean {
  const words = [...jobWords(job)];
  return words.length > 0 && words.every((word) => lineCovers({ title, detail: null }, word));
}

function intakeCovers(
  line: { title: string; detail: string | null },
  job: string,
  missing: readonly string[],
): boolean {
  const excluded = missing.some((entry) => {
    if (!RE_EXCLUDED_WORK.test(entry)) return false;
    const work = entry.replace(/^[^:]+:\s*/, '');
    return taskTitleCovers(job, work) || taskTitleCovers(work, job);
  });
  return excluded ? taskTitleCovers(line.title, job) : lineCovers({ title: line.title, detail: null }, job);
}

const normalWork = (work: string): string => work.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Work the customer named that no line covers. A job she added after the quote went is covered only by
 * a line that is not one of the quoted lines kept as they were: a word it shares with the kitchen tap
 * does not cover a tap in the utility room (`kept` are the quoted lines' titles, `added` the jobs she added).
 */
function uncoveredWork(
  named: readonly string[],
  out: IntakeOutput,
  after: { kept: ReadonlySet<string>; added: ReadonlySet<string> } = { kept: new Set(), added: new Set() },
): string[] {
  return named.filter(
    (job) =>
      !regulatedMatch(job) &&
      !out.lines.some(
        (line) =>
          !(after.added.has(normalWork(job)) && after.kept.has(normalWork(line.title))) &&
          intakeCovers(line, job, out.missing),
      ) &&
      // A note that work was withdrawn covers work she took off, never one she added beside it.
      !out.missing.some(
        (missing) =>
          !after.added.has(normalWork(job)) &&
          RE_WITHDRAWN.test(missing) &&
          lineCovers({ title: missing, detail: null }, job),
      ),
  );
}

const INTAKE_SYSTEM = [
  'You are the Quoting specialist. You never write to the customer. You turn the thread into the lines of a quote for the pricing engine to price, for the assigned handyman to approve. No prose and never a figure of money. You do not estimate time or a price.',
  'lines: one per piece of eligible work the customer asked for, title in plain words ("Replace one 6ft fence panel"), a category, qty, detail (what matters for pricing: size, material, access, what the customer supplies), assumptions the quote will state, and what is not included. Only what the thread supports; never invent.',
  `category: how to file a line, by its work (the category sets the price; subcategories, the keys listed under it, decide who is offered the job):\n${FILING_GUIDE}`,
  'Only work the customer asked for is a line. A defect, damage or wear seen only in a photo description is never a line.',
  'For a supported task in the scoping assessment, copy its task text exactly as the line title. Do not shorten or rephrase it: the title associates the scoping assumptions with that line. Put any further pricing detail in detail.',
  'priceBoth: when the customer asks for the price of two ways of doing the same job and will keep one (an electric or a mixer shower, with or without something, a price for both), make one line for the first way and put the other way in priceBoth, never as a second line; null otherwise. Keep it whenever the customer asked, however the job is described.',
  'Who supplies depends on our price: when the customer says it depends on what we can get a part for (or a recorded brief note supply_both_ways_<material> is true), make one line for fitting the part the customer supplies (title "Fit customer-supplied <part>", detail says the customer supplies it) and put "supplying and fitting the <part> ourselves" in priceBoth. Never ask which; never use the customer\'s own figure.',
  'Gas and asbestos work are never a line. A boiler cupboard, casing or box is joinery and remains ours. If the desk or your reading suggests other work might be excluded, name it in missing as excluded for the assigned handyman to decide; never silently drop it. Quote the eligible work beside it; artex is work we do.',
  'missing: work the customer asked for that is not a line, each as "withdrawn: <the work>", "gas or asbestos: <the work>" for gas or asbestos, or "excluded: <the work>" for other excluded work. Nothing else; empty when there is none.',
  'Reply with the JSON object only.',
].join('\n');
/** The stable prompt, for the cache pre-warm at deploy (`./models/prewarm.ts`). */
export const QUOTING_INTAKE_SYSTEM = INTAKE_SYSTEM;

/** What the desk hands the lane. The drafter prices; this package never opens a table. */
export interface DraftInput {
  /** Confirmed facts in this turn, before the durable case file save. */
  caseFile?: CaseFile;
  /** Persist before pricing queues the offer, even while the desk is still composing. */
  customerTimeframeFact?: Fact;
  jobId: string;
  lines: IntakeLine[];
  /** Titles the coverage belt added after the intake left them out. Absent when it added none. */
  added?: string[];
  /**
   * Drafted because the lead agent's case passed the gate (WP4). A quote agent draft whose questions
   * reopen the gate then waits for the customer's answers instead of going to a handyman, and a
   * draft after a reopen redrafts the one that asked, with the answers the customer gave. Once the
   * case has had its reopen (`reopenSpent`), the draft's questions are its assumptions and it goes
   * to a handyman whatever they are.
   */
  gate?: {
    redraftOf: string | null;
    answers: Array<{ question: string; answer: string }>;
    reopenSpent?: boolean;
  };
  /**
   * The customer changed the work on a quote she already has: redraft from Handy's standing price
   * (`sourceVersionId`) for the work as it now stands. The price writer keeps the standing version
   * when the redraft charges the same (`DraftedLines.unchanged`), and replaces it otherwise. Its
   * questions are assumptions: nothing waits for an answer.
   */
  reprice?: {
    sourceVersionId: string;
    /** Titles of the jobs on that quote she withdrew, as the reading named them. */
    withdrawn?: string[];
  };
}

export interface DraftedLines {
  quoteId: string;
  versionId: string;
  created: boolean;
  /** Why the estimator fell back, when it did. The draft was still written. */
  estimatorFailed: string | null;
  lines: Array<{
    lineKey: string;
    description: string;
    aiMinutes: number | null;
    minutes: number;
    timeSource: string;
  }>;
  /** The quote agent's open questions, where it drafted; the gate reads the high-impact ones. */
  openQuestions?: Array<{ question: string; impact: string; field: string | null }>;
  /** The draft waits for the customer's answers to its questions; no handyman has it yet. */
  awaitingAnswers?: boolean;
  /** A re-price charged what the standing version charges: `versionId` is that version, untouched. */
  unchanged?: boolean;
}

export interface QuoteDrafter {
  draft(input: DraftInput): Promise<DraftedLines>;
  /**
   * The draft already stored for this job in these terms, read back with no model called: an earlier
   * attempt of a retried turn stored it and then failed. Absent, or null, and the turn drafts.
   */
  stored?(input: Pick<DraftInput, 'jobId' | 'gate' | 'caseFile' | 'reprice'>): Promise<DraftedLines | null>;
}

export interface QuotingLane {
  /** The job this conversation was opened for, or null when none is. */
  jobIdOf(file: CaseFile): Promise<string | null> | string | null;
  draft: QuoteDrafter;
  now?: () => Date;
}

export interface QuotingDeps {
  /** Off unless set: the case must hold a readiness pass to enter, and it is checked again before the draft is stored. */
  quoteReadiness?: boolean;
  /** The lead agent's case passed the gate: the draft is asked for in the gate's terms (`DraftInput.gate`). */
  gatePassed?: boolean;
  /**
   * The customer has had the one question after the postcode (ruling 268): the draft's questions are
   * its assumptions, as once the case has had its reopen.
   */
  questionAfterPostcode?: boolean;
  /**
   * Re-price a quote the customer already has, for the work as her latest message leaves it
   * (`DraftInput.reprice`). The sent quote does not stop the draft, and nothing is asked first.
   */
  reprice?: {
    sourceVersionId: string;
    /**
     * The titles of the jobs on that quote. A job a person added may be nowhere on the thread, and
     * the drafter cannot tell a line missing from the reading from one the customer took off.
     */
    standing: readonly string[];
    /** The jobs she added after the quote went, as she named them: a quoted line never covers one. */
    added?: readonly string[];
  };
  /** Told of the draft once it is stored. */
  onDrafted?(drafted: DraftedLines): void;
  lane: QuotingLane;
  /** The job the turn already knows. Null or absent, and the lane looks it up. */
  jobId?: string | null;
  now?: () => Date;
  file?: CaseFileDeps;
}

/** The route fields this lane reads. A full route is assignable to it. */
export interface QuoteRoute {
  intent: string | null;
  turnKind: string;
  asks: ReadonlyArray<{ intent: string; asked?: string }>;
}

const QUIET_TURN = new Set(['promise_of_more', 'not_ready', 'short_pause']);

function emptyProposal(ready = false): Proposal {
  return {
    nextQuestion: null,
    offerCall: false,
    mentionPhotos: false,
    thankForMedia: false,
    ready,
    holds: [],
  };
}

/** The whole thread. A job named on the first turn of a long thread is still owed a line. */
function threadFor(file: CaseFile, turn: Turn): string {
  return turnsAsRead(file)
    .map((t) => {
      const media = t.media.length
        ? ` [${t.media.map((m) => (m.description ? `${m.kind}: ${m.description.description}` : m.kind)).join('; ')}]`
        : '';
      const who = t.direction === 'inbound' ? 'customer' : 'desk';
      return `${isTurnOf(t, turn) ? '>> ' : ''}${who}: ${t.body}${media}`;
    })
    .join('\n');
}

function stillSending(file: CaseFile, turn: Turn, route: QuoteRoute): boolean {
  if (route.turnKind === 'promise_of_more') return true;
  const ids = new Set(messagesOf(turn));
  return file.facts.some(
    (f) =>
      f.key === 'promise_of_more' &&
      /^(true|yes)$/i.test(f.value) &&
      f.source.kind === 'thread' &&
      ids.has(f.source.turnId),
  );
}

function toIntakeLines(
  lines: IntakeOutput['lines'],
  added: readonly string[],
  review: string | null,
): IntakeLine[] {
  const out: IntakeLine[] = lines.map((l, i) => {
    const qty = l.qty > 1 ? `Quantity: ${l.qty}.` : '';
    const both = l.priceBoth ? `${PRICE_BOTH_MARK}${l.priceBoth}.` : '';
    const detail = [l.detail, qty, both].filter(Boolean).join(' ').trim();
    return {
      lineId: `line_${i + 1}`,
      title: l.title,
      detail: detail || null,
      category: l.category,
      subcategories: l.subcategories ?? [],
      ...(l.qty > 1 ? { quantity: l.qty } : {}),
      assumptions: l.assumptions,
      notIncluded: l.notIncluded,
      ...(review ? { addedFromThread: true, reviewNote: review } : {}),
    };
  });
  for (const title of added) {
    out.push({
      lineId: `line_${out.length + 1}`,
      title,
      detail: null,
      category: null,
      assumptions: [],
      notIncluded: [],
      addedFromThread: true,
      ...(review ? { reviewNote: review } : {}),
    });
  }
  return out;
}

function quotingConnection(
  file: CaseFile,
  turn: Turn,
  party: Party,
  deps: QuotingDeps,
): Promise<ToolConnection> {
  return ToolConnection.open('quoting', {
    quoting: { file: (id) => (id === file.id ? frozenCopy(file) : null) },
    shared: laneSharedContext(() => file, {
      turn: frozenCopy(turn),
      party: frozenCopy(party),
      now: deps.now ?? deps.lane.now,
    }),
  });
}

/** Room for the intake's answer, first reading or re-price alike. */
export const INTAKE_MAX_TOKENS = 4000;

/** The one intake question about a thread: the words put to the model, and room for its answer. */
interface IntakeAsk {
  user: string;
  maxTokens: number;
}

/** `standing` is the jobs on the quote the customer already has, on a re-price; null on a first reading. */
function intakeAsk(file: CaseFile, turn: Turn, party: Party, standing: readonly string[] | null): IntakeAsk {
  return {
    user: [
      `Customer: ${party.name ?? 'unknown name'}. Job type: ${file.job.type ?? 'unknown'}. Location: ${file.job.location ?? 'unknown'}.`,
      `Scoping assessment (use these supported tasks and explicit assumptions): ${JSON.stringify(recordedScope(file)?.assessment ?? null)}`,
      `Recorded brief notes: ${JSON.stringify(file.facts.filter((fact) => fact.key.startsWith('brief_note:')).map(({ key, value }) => ({ key, value })))}`,
      ...(standing
        ? [
            'The customer already has a quote for this work and the newest turn may change it. Write the lines for the work as it now stands: what she changed is as she now says it, what she left alone is as it was, and work she withdrew is named in missing as withdrawn.',
            `Jobs on the quote she has: ${JSON.stringify(standing)}. Each is still wanted unless she withdrew it, even where the thread never mentions it: give each a line, with its title copied exactly where she left it alone. One she withdrew gets no line and is named in missing as "withdrawn: <its title, copied exactly>".`,
          ]
        : []),
      'Thread, oldest first (the newest turn is marked >>):',
      threadFor(file, turn),
    ].join('\n'),
    // Every job on the thread is a line, so a long list (Zaid's eleven jobs used all of 1,500) needs the
    // room a re-price has, and an answer cut off at the cap is unreadable. The cap holds the model's
    // thinking too: over the gateway, medium effort gives Claude half of it to think in.
    maxTokens: INTAKE_MAX_TOKENS,
  };
}

const askIntake = (client: ModelClient, asked: IntakeAsk) =>
  client.structured({
    role: 'specialist',
    model: SPECIALIST_MODEL,
    effort: 'medium',
    system: INTAKE_SYSTEM,
    user: asked.user,
    schema: intakeOutputSchema,
    maxTokens: asked.maxTokens,
  });

/** The second look, at work owed a line that the first answer gave none; what is still uncovered is `added`. */
async function coverNamedWork(
  client: ModelClient,
  asked: IntakeAsk,
  first: {
    out: IntakeOutput;
    named: readonly string[];
    standing: readonly string[];
    reprice: boolean;
    /** The jobs she added after the quote went, as she named them. */
    addedAfter?: readonly string[];
  },
): Promise<{ out: IntakeOutput; added: string[]; records: SpecialistReturn['calls'] }> {
  const { named, standing, reprice } = first;
  const after = {
    kept: new Set(standing.map(normalWork)),
    added: new Set((first.addedAfter ?? []).flatMap(jobPhrasesOf).map(normalWork)),
  };
  const records: SpecialistReturn['calls'] = [];
  let { out } = first;
  const owed = [...standing, ...named];
  let uncovered = uncoveredWork(owed, out, after);
  if (uncovered.length) {
    const again = [
      asked.user,
      `${reprice ? 'Work on her quote or named on this thread' : 'Work the customer named on this thread'} that none of your lines covers: ${uncovered.map((j) => `"${j}"`).join('; ')}. Every piece of eligible work they asked for is a line: add one for each, or name it in the title of the line that already covers it; incidental detail never covers a separate job. If they withdrew it, name it in missing as "withdrawn: <the work>"; if it is gas or asbestos work, as "gas or asbestos: <the work>"; if it is electrical installation, other regulated or structural work, or work the desk has excluded, as "excluded: <the work>". Only gas or asbestos work is excluded automatically; other possibly excluded work goes to the assigned handyman to decide.`,
    ].join('\n');
    const retry = await askIntake(client, { ...asked, user: again });
    records.push(retry.record);
    if (retry.output) {
      const second = clampIntake(withoutRegulatedWork(retry.output));
      const merged = withoutRegulatedWork({
        ...second,
        missing: [...new Set([...out.missing, ...second.missing])],
        lines: [
          ...second.lines,
          ...lostLines(out.lines, second.lines, (line, job) =>
            intakeCovers(line, job, [...out.missing, ...second.missing]),
          ),
        ],
      });
      const still = uncoveredWork(owed, merged, after);
      out = withoutRegulatedWork({
        ...(still.length <= uncovered.length ? merged : out),
        missing: merged.missing,
      });
      uncovered = uncoveredWork(owed, out, after);
    }
  }
  // The thread's name for a job already owed from the quote is that job, not a second line.
  const added = uncovered
    .filter(
      (job) =>
        standing.includes(job) ||
        !uncovered.some(
          (other) => standing.includes(other) && lineCovers({ title: other, detail: null }, job),
        ),
    )
    .map(lineTitleFor);
  return { out, added, records };
}

/** The reading as quote lines, each with what the case already holds against it. */
function composeIntakeLines(
  file: CaseFile,
  out: IntakeOutput,
  added: readonly string[],
  gatePassed: boolean,
): { lines: IntakeLine[] } | { unassociated: string } {
  const assessedLines = recordedScope(file)?.assessment.lines ?? [];
  const uncertain = out.missing.filter((missing) => {
    if (!RE_EXCLUDED_WORK.test(missing)) return false;
    return !regulatedMatch(missing.replace(/^[^:]+:\s*/, ''));
  });
  const review = uncertain.length
    ? `The desk read possibly excluded work; the assigned handyman must decide: ${uncertain.join('; ')}`
    : null;
  const intakeLines = toIntakeLines(out.lines, added, review);
  const matches = intakeLines.map((line) => {
    const words = jobWords(line.title);
    return assessedLines.filter((supported) => {
      const taskWords = jobWords(supported.task);
      return (
        (intakeLines.length === 1 && assessedLines.length === 1 && line.category === supported.category) ||
        (words.size > 0 && words.size === taskWords.size && [...words].every((word) => taskWords.has(word)))
      );
    });
  });
  for (const supported of assessedLines.filter((line) => line.assumptions.length > 0)) {
    const candidates = matches.filter((tasks) => tasks.includes(supported));
    if (candidates.length !== 1 || candidates[0]!.length !== 1)
      return { unassociated: `Scoping assumptions cannot be associated unambiguously: ${supported.task}` };
  }
  // What the gate settled without the customer: a photo field taken from their description, and a
  // detail the taxonomy assumes rather than asks (a solid wall above a window).
  const assumed = gatePassed ? assumedFieldAssumptions(file) : [];
  const described = gatePassed ? [...fromDescriptionAssumptions(file), ...assumed] : [];
  const describedLines = described.map((supported) => {
    const taskWords = jobWords(supported.task ?? '');
    const candidates = intakeLines.flatMap((line, index) => {
      const words = jobWords(line.title);
      return supported.task &&
        (assumed.includes(supported)
          ? taskTitleCovers(line.title, supported.task)
          : (intakeLines.length === 1 && line.category === supported.category) ||
            (words.size > 0 &&
              words.size === taskWords.size &&
              [...words].every((word) => taskWords.has(word))))
        ? [index]
        : [];
    });
    return {
      ...supported,
      scoped: assumed.includes(supported) && !!supported.task,
      line: candidates.length === 1 ? candidates[0] : null,
    };
  });
  const gas = gasAskedFor(file);
  const lines = intakeLines.map((line, index) => ({
    ...line,
    ...(gas ? { notIncluded: [...new Set([...(line.notIncluded ?? []), gas])] } : {}),
    assumptions: [
      ...new Set([
        ...(line.assumptions ?? []),
        ...matches[index]!.flatMap((supported) => supported.assumptions),
        ...describedLines
          .filter((item) => item.line === index || (item.line === null && !item.scoped))
          .map((item) => item.assumption),
      ]),
    ],
  }));
  return { lines };
}

/**
 * The conversation read into quote lines for a person who asked for a draft: the desk's own reading,
 * second look included, as it reads a case that passed the gate. It asks the customer nothing and
 * changes nothing on the case.
 */
export async function readIntakeLines(
  file: CaseFile,
  turn: Turn,
  party: Party,
  client: ModelClient,
): Promise<{ lines: IntakeLine[] } | { error: string }> {
  const asked = intakeAsk(file, turn, party, null);
  const res = await askIntake(client, asked);
  if (!res.output) return { error: res.error ?? 'the intake model returned nothing' };
  const named = jobsNamed(file);
  const covered = await coverNamedWork(client, asked, {
    out: clampIntake(withoutRegulatedWork(res.output, named)),
    named,
    standing: [],
    reprice: false,
  });
  const composed = composeIntakeLines(file, covered.out, covered.added, true);
  return 'unassociated' in composed ? { error: composed.unassociated } : composed;
}

/**
 * Draft a quote for the assigned handyman, or say why this turn does not. Never prose.
 * A job without a current supported task/category/time assessment and confirmed full postcode is not drafted.
 */
export function quote(
  file: CaseFile,
  turn: Turn,
  party: Party,
  route: QuoteRoute,
  client: ModelClient,
  deps: QuotingDeps,
): Promise<SpecialistReturn> {
  return traceSpecialist('quoting', turn, async () => {
    let conn: ToolConnection | null = null;
    try {
      conn = await quotingConnection(file, turn, party, deps);
      const out = await quoteThrough(conn, file, turn, party, route, client, deps);
      return { ...out, toolCalls: conn.calls };
    } catch (error) {
      rethrowObsoleteWork(error);
      const match = error instanceof Error ? error.message : String(error);
      return {
        specialist: 'quoting',
        factIds: [],
        calls: [],
        toolCalls: conn?.calls ?? [],
        proposal: { ...emptyProposal(true), holds: [{ reason: 'draft_failed', match }] },
        notes: [{ kind: 'quote_draft_failed' }],
        note: `quoting: draft failed (${match})`,
        error: match,
      };
    } finally {
      await conn?.close();
    }
  });
}

async function quoteThrough(
  conn: ToolConnection,
  file: CaseFile,
  turn: Turn,
  party: Party,
  route: QuoteRoute,
  client: ModelClient,
  deps: QuotingDeps,
): Promise<SpecialistReturn> {
  const calls: SpecialistReturn['calls'] = [];
  const now = deps.now ?? deps.lane.now ?? (() => new Date());
  const fileDeps: CaseFileDeps = { now, ...deps.file };
  const base = (over: Partial<SpecialistReturn> & Pick<SpecialistReturn, 'proposal'>): SpecialistReturn => ({
    specialist: 'quoting',
    factIds: [],
    calls,
    error: null,
    notes: [],
    note: null,
    ...over,
  });
  const failed = (match: string): SpecialistReturn =>
    base({
      proposal: { ...emptyProposal(true), holds: [{ reason: 'draft_failed', match }] },
      notes: [{ kind: 'quote_draft_failed' }],
      note: `quoting: draft failed (${match})`,
      error: match,
    });

  const standing = deps.reprice?.standing ?? [];
  const reprice = deps.reprice ? { sourceVersionId: deps.reprice.sourceVersionId } : undefined;
  if (SENT_STAGES.has(file.stage) && !reprice) {
    return base({
      proposal: emptyProposal(),
      notes: [{ kind: 'quote_unreadable' }],
      note: 'quoting: the quote could not be read',
    });
  }
  // A draft the quoter's questions reopened the gate on is redrafted once the gate passes again.
  if (file.job.quoteRef && !reprice && !(deps.gatePassed && file.gateReopen)) {
    return base({
      proposal: { ...emptyProposal(true) },
      notes: [{ kind: 'quote_unpriced', drafted: true }],
      note: `quoting: ${file.job.quoteRef} is with the assigned handyman`,
    });
  }
  const passed = deps.quoteReadiness && !deps.gatePassed && !reprice ? quoteReadiness(file) : null;
  if (!deps.gatePassed && !reprice && (passed ? passed.verdict !== 'pass' : !scopedReady(file))) {
    return base({
      proposal: emptyProposal(),
      note:
        passed?.verdict === 'refuse'
          ? `quoting: the job is not ready to draft; gap ${passed.gap.key}`
          : 'quoting: the job is not ready to draft',
    });
  }
  // On the lead agent's path the gate passed on the job list the customer described: that desk
  // never asks whether that is everything (the captain, 23 Oct 2026, superseding answer 187).
  const jobList = deps.gatePassed || reprice ? 'answered' : jobListState(file, now());
  const priceRequested = /\b(?:price|quote|quotation|cost|how much)\b/i.test(turn.body);
  if (jobList === 'waiting' && !priceRequested) {
    return base({
      proposal: emptyProposal(),
      note: 'quoting: asked whether that is everything; the draft waits for the reply or two quiet hours',
    });
  }

  const given = deps.jobId;
  const jobId = given ? given : await deps.lane.jobIdOf(file);
  if (!jobId) return failed('no job is open for this conversation');
  const gate = reprice
    ? undefined
    : deps.gatePassed
      ? {
          redraftOf: file.gateReopen?.versionId ?? null,
          answers: reopenAnswers(file),
          ...(quoterReopensSpent(file) || deps.questionAfterPostcode ? { reopenSpent: true } : {}),
        }
      : undefined;
  /** The draft on the case: the quote it is, and the turn's quote request answered by it. */
  const landed = (drafted: DraftedLines, note: string): SpecialistReturn => {
    file.job.quoteRef = drafted.quoteId;
    deps.onDrafted?.(drafted);
    for (const request of file.requests?.filter(
      (q) => q.turnId === turn.id && q.intent === 'quote_request',
    ) ?? []) {
      request.outcome = 'action';
      request.evidenceId = drafted.versionId;
    }
    return base({
      proposal: { ...emptyProposal(true) },
      notes: [{ kind: 'quote_unpriced', drafted: true }],
      note: `quoting: ${note}`,
    });
  };
  // A retried turn's earlier attempt may have stored the draft before it failed: that draft stands.
  const stored = await deps.lane.draft.stored?.({
    jobId,
    caseFile: file,
    ...(gate ? { gate } : {}),
    ...(reprice ? { reprice } : {}),
  });
  if (stored)
    return landed(
      stored,
      `kept ${stored.quoteId}, which an earlier attempt drafted for the assigned handyman`,
    );

  const asked = intakeAsk(file, turn, party, reprice ? standing : null);
  const res = await askIntake(client, asked);
  calls.push(res.record);
  if (!res.output) {
    const unwritten = failed(res.error ?? 'the intake model returned nothing');
    // A refusal is the model declining, which the same call would do again.
    if (res.refused) return unwritten;
    return {
      ...unwritten,
      modelFailure: { status: res.failure === 'provider' ? (res.status ?? null) : null },
    };
  }

  const named = await jobsFromTool(conn, file);
  let out = clampIntake(withoutRegulatedWork(res.output, named));
  if (
    !priceRequested &&
    jobList === 'not_asked' &&
    (out.lines.length > 1 || stillSending(file, turn, route))
  ) {
    ask(file, JOB_LIST_SUBJECT, fileDeps);
    const why = out.lines.length > 1 ? `${out.lines.length} jobs named` : 'the customer is still sending';
    const quiet = QUIET_TURN.has(route.turnKind);
    return base({
      proposal: quiet
        ? emptyProposal()
        : { ...emptyProposal(), nextQuestion: { subject: JOB_LIST_SUBJECT, unknowns: [] } },
      notes: quiet ? [] : [{ kind: 'job_list_check' }],
      note: quiet
        ? `quoting: the draft waits; asked whether that is everything (${why}) without a question on this turn`
        : `quoting: asked once whether that is everything (${why}); the draft follows the reply or two quiet hours`,
    });
  }

  const covered = await coverNamedWork(client, asked, {
    out,
    named,
    standing,
    reprice: !!reprice,
    addedAfter: deps.reprice?.added,
  });
  calls.push(...covered.records);
  out = covered.out;
  const composed = composeIntakeLines(file, out, covered.added, !!deps.gatePassed);
  if ('unassociated' in composed) return failed(composed.unassociated);
  const { lines } = composed;
  const { added } = covered;
  if (!lines.length)
    return base({ proposal: emptyProposal(), note: 'quoting: no eligible work remains to draft' });
  const customerTimeframeFact = file.facts.findLast((fact) => fact.key === 'customer_timeframe');
  // The intake calls above take time; the pass covers the scope it was given on, not the one at commit.
  const recheck = passed?.verdict === 'pass' ? passStillHolds(file, passed.binding) : null;
  if (recheck?.verdict === 'refuse')
    return base({
      proposal: emptyProposal(),
      note: `quoting: the scope moved before the draft was stored; gap ${recheck.gap.key}`,
    });
  try {
    const drafted = await deps.lane.draft.draft({
      jobId,
      caseFile: file,
      ...(customerTimeframeFact ? { customerTimeframeFact } : {}),
      lines,
      ...(added.length ? { added } : {}),
      ...(gate ? { gate } : {}),
      ...(reprice
        ? {
            reprice: {
              ...reprice,
              withdrawn: out.missing.flatMap((m) => /^\s*withdrawn\s*:\s*(.+)$/i.exec(m)?.[1] ?? []),
            },
          }
        : {}),
    });
    const fellBack = drafted.estimatorFailed ? `; the estimator fell back (${drafted.estimatorFailed})` : '';
    return landed(drafted, `drafted ${drafted.quoteId} for the assigned handyman${fellBack}`);
  } catch (error) {
    rethrowObsoleteWork(error);
    const match = error instanceof Error ? error.message : String(error);
    return failed(match);
  }
}

/**
 * The gas work the customer asked for beside the work we do, as the quote records it: never a line,
 * always not included (rulings 240, 254). Null when the thread asked for none.
 */
export function gasAskedFor(file: CaseFile): string | null {
  const asked = file.turns
    .filter((t) => t.direction === 'inbound' && regulatedLineFor(t.body) === 'gas')
    .map((t) => regulatedMatch(t.body))
    .filter((m): m is string => !!m);
  if (!asked.length) return null;
  const work = [...new Set(asked.map((m) => m.toLowerCase()))].join(', ');
  return `Gas work (${work}): it needs a Gas Safe registered engineer`;
}

/** The jobs the quoting server names, or the same reading locally when the call is refused. */
async function jobsFromTool(conn: ToolConnection, file: CaseFile): Promise<string[]> {
  const out = await conn.call<{ jobs?: string[] }>('named_jobs', { caseFileId: file.id });
  if (!isRefusal(out) && Array.isArray(out.jobs)) return out.jobs;
  return jobsNamed(file);
}
