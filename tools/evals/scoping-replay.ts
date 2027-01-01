/**
 * The scoping benchmark's as-built replay (HAO-2000's frozen cases, HAO-2010's baseline). Each frozen
 * case is played through the desk's lead turn (`playTurn`, the same turn loop the scoping suite
 * runs) with an invented customer, and the five baseline measures are read from what the desk did.
 *
 * A case is one enquiry on WhatsApp: its first message carries the opener and every input it
 * supplies, then each answer the case's answer order names comes in its own message. Nothing is
 * sent anywhere: the customer is invented and the tools answer from the recorded tools.
 *
 *   automaticQuoteFirstShare  complete cases whose first turn asks nothing and passes the gate
 *   askCount                  scoping questions the desk asked, summed over every case, and the mean per case
 *   scopeCoverage             required inputs captured at or above their confidence, over every case's final brief
 *   progress                  omission cases whose omitted input is captured after the customer answers it
 *   sideAnswer                not read: no frozen case carries a side question (recorded as null)
 *
 * The live run needs OPENROUTER_API_KEY in its environment and stays under the spend guard (a run cap
 * of £5 unless `--max-run-gbp`; the day cap and the lock are the guard's own). It does not book into
 * the repository: `--record-baseline` writes the baseline record the manifest reads.
 * `--resume <report>` plays only the cases a saved partial run did not finish, keeping its finished cases.
 */
import {
  enableSpendMeter,
  modelLayer,
  scopingQuestionsIn,
  type LeadCase,
  type LeadMessage,
  type ModelClient,
} from '@handy-os/agents';
import { GATE_TAXONOMY } from '@handy-os/contracts';
import {
  beginGuard,
  emptyTrial,
  loadScopingBenchManifest,
  noSpendFlags,
  recordedTools,
  releaseOnSignal,
  SCOPING_BENCH_BASELINE,
  takeSpendFlag,
  type AgentUnderTest,
  type BenchCase,
  type RecordedTools,
  type ScopingMeasures,
} from '@handy-os/evals';
import { gate } from '@handy-os/domain';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { metered } from './agents';
import { leadCaseOf, playTurn } from './lead';

export interface AnswersFile {
  opener: string;
  answers: Record<string, string>;
}

export const ANSWERS_FILE = fileURLToPath(
  new URL('../../packages/evals/scoping-bench/replay-answers.json', import.meta.url),
);

export const loadAnswers = (file: string = ANSWERS_FILE): AnswersFile =>
  JSON.parse(readFileSync(file, 'utf8')) as AnswersFile;

/** The invented customer's messages for a case, in order: the opener with every supplied input, then each answer. */
export function customerTurnsOf(c: BenchCase, answers: AnswersFile): string[] {
  const answer = (key: string): string => {
    const text = answers.answers[key];
    if (text === undefined) throw new Error(`replay-answers.json has no customer words for ${key}`);
    return text;
  };
  const first = [answers.opener, ...c.supplied.map(answer)].join(' ');
  return [first, ...c.answerOrder.map(answer)];
}

/** One turn of a replayed case: what the desk replied, how many questions it asked, and its brief after the turn. */
export interface ReplayTurn {
  reply: string | null;
  questions: number;
  questionsAsked: number;
  brief: LeadCase['brief'];
}

export interface CaseRun {
  id: string;
  kind: BenchCase['kind'];
  taxonomyCategory: string;
  turns: ReplayTurn[];
  error: string | null;
}

const requiredOf = (taxonomyCategory: string) =>
  GATE_TAXONOMY.categories.find((c) => c.id === taxonomyCategory)!.fields.filter((f) => !f.optional);

/** An input counts as captured when the brief holds it at or above the taxonomy's confidence for it. */
function captured(brief: LeadCase['brief'], field: { key: string; minConfidence: number }): boolean {
  const f = brief.fields[field.key];
  return !!f && f.value !== '' && f.confidence >= field.minConfidence;
}

const passes = (turn: ReplayTurn): boolean =>
  gate(GATE_TAXONOMY, { ...turn.brief, questionsAsked: turn.questionsAsked }).verdict === 'pass';

const share = (met: number, of: number) => (of === 0 ? 0 : met / of);

/**
 * The five measures over every case. An errored case keeps its denominator and counts as not met, so a
 * run that stopped early reads lower, never higher.
 */
export function measuresOf(cases: BenchCase[], runs: Map<string, CaseRun>): ScopingMeasures {
  let total = 0;
  let quoteFirstMet = 0;
  let quoteFirstOf = 0;
  let captureCaptured = 0;
  let captureOf = 0;
  let progressMet = 0;
  let progressOf = 0;
  for (const c of cases) {
    const run = runs.get(c.id);
    const turns = run && !run.error ? run.turns : [];
    total += turns.reduce((n, t) => n + t.questions, 0);
    const finalBrief = turns.at(-1)?.brief;
    const required = requiredOf(c.taxonomyCategory);
    captureOf += required.length;
    if (finalBrief) captureCaptured += required.filter((f) => captured(finalBrief, f)).length;
    if (c.kind === 'complete') {
      quoteFirstOf += 1;
      const first = turns[0];
      if (first && first.questions === 0 && passes(first)) quoteFirstMet += 1;
    } else {
      progressOf += 1;
      if (
        finalBrief &&
        c.omitted &&
        captured(
          finalBrief,
          requiredOf(c.taxonomyCategory).find((f) => f.key === c.omitted)!,
        )
      )
        progressMet += 1;
    }
  }
  return {
    askCount: { total, cases: cases.length, mean: share(total, cases.length) },
    automaticQuoteFirstShare: {
      met: quoteFirstMet,
      of: quoteFirstOf,
      share: share(quoteFirstMet, quoteFirstOf),
    },
    scopeCoverage: { captured: captureCaptured, of: captureOf, share: share(captureCaptured, captureOf) },
    sideAnswer: null,
    progress: { met: progressMet, of: progressOf, share: share(progressMet, progressOf) },
  };
}

/** One case played turn by turn: each customer message on the thread so far, the desk's reply added to it. */
export async function replayCase(
  c: BenchCase,
  answers: AnswersFile,
  client: ModelClient,
  tools: RecordedTools,
): Promise<CaseRun> {
  const thread: LeadMessage[] = [];
  const turns: ReplayTurn[] = [];
  let brief: LeadCase['brief'] = { category: null, fields: {}, questions: [] };
  let callOffered = false;
  let questionsAsked = 0;
  const run: CaseRun = { id: c.id, kind: c.kind, taxonomyCategory: c.taxonomyCategory, turns, error: null };
  for (const text of customerTurnsOf(c, answers)) {
    thread.push({ n: thread.length + 1, from: 'customer', text, at: null, media: [] });
    const leadCase = {
      ...leadCaseOf(thread.slice(), 'chat_scoping'),
      brief: structuredClone(brief),
      callOffered,
    };
    const result = await playTurn(client, leadCase, tools);
    if (result.exit === 'error') {
      run.error = result.error ?? 'the turn failed';
      return run;
    }
    const reply = result.reply?.text ?? null;
    const questions = reply ? scopingQuestionsIn(reply).length : 0;
    if (reply) thread.push({ n: thread.length + 1, from: 'agent', text: reply, at: null, media: [] });
    questionsAsked += questions;
    brief = leadCase.brief;
    callOffered ||= result.effects.some((e) => e.kind === 'offer_call');
    turns.push({ reply, questions, questionsAsked, brief: structuredClone(brief) });
  }
  return run;
}

/** The case as a replay agent: one trial per case, its spend booked on the trial by the metered wrapper. */
export function replayAgent(
  client: () => ModelClient,
  tools: RecordedTools,
  answers: AnswersFile,
): AgentUnderTest<BenchCase> {
  return async (c, { trial }) => {
    try {
      const run = await replayCase(c, answers, client(), tools);
      return { ...emptyTrial(c.id, 'live', trial), output: run };
    } catch (err) {
      const run: CaseRun = {
        id: c.id,
        kind: c.kind,
        taxonomyCategory: c.taxonomyCategory,
        turns: [],
        error: err instanceof Error ? err.message : String(err),
      };
      return { ...emptyTrial(c.id, 'live', trial), output: run, error: run.error ?? undefined };
    }
  };
}

// ----------------------------------------------------------------------------- the live run

/**
 * The cases a saved partial report already played without an error, and the spend it booked, so a resumed
 * run plays only the rest and reads one baseline over every case. An errored case is played again.
 */
export function priorRunsOf(file: string): { runs: Map<string, CaseRun>; spentPence: number } {
  const report = JSON.parse(readFileSync(file, 'utf8')) as { spentPence: number; runs: CaseRun[] };
  const runs = new Map<string, CaseRun>();
  for (const run of report.runs) if (!run.error) runs.set(run.id, run);
  return { runs, spentPence: report.spentPence };
}

async function main(argv: string[]) {
  const flags = noSpendFlags();
  let out = 'eval-results/scoping-replay';
  let recordBaseline = false;
  let resume: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i]!;
    const value = () => {
      const next = argv[++i];
      if (!next) throw new Error(`${key} needs a value`);
      return next;
    };
    if (takeSpendFlag(key, value, flags)) continue;
    if (key === '--out') out = value();
    else if (key === '--record-baseline') recordBaseline = true;
    else if (key === '--resume') resume = value();
    else throw new Error(`Unknown option ${key}`);
  }
  if (!process.env.OPENROUTER_API_KEY) throw new Error('No OpenRouter credential in the environment');

  const cases = loadScopingBenchManifest().cases;
  const answers = loadAnswers();
  const tools = recordedTools();
  const prior = resume ? priorRunsOf(resume) : { runs: new Map<string, CaseRun>(), spentPence: 0 };
  const runs = new Map<string, CaseRun>(prior.runs);
  const todo = cases.filter((c) => !runs.has(c.id));
  console.log(`resuming: ${runs.size} cases kept from ${resume ?? 'no report'}, ${todo.length} to run`);
  const runId = `scoping-replay-${new Date().toISOString().replaceAll(':', '-')}`;
  const guard = beginGuard({
    runId,
    kind: 'scoping-replay',
    // The first replay cost about 8p a case (£3.04 over 38 cases), so the projection follows the cases still to play.
    projectedPence: todo.length * 8,
    flags,
    log: console.log,
  });
  if (!guard) process.exit(3);
  const unhook = releaseOnSignal(guard);
  enableSpendMeter();
  const agent = metered(
    replayAgent(() => modelLayer(), tools, answers),
    guard,
  );

  let spentPence = prior.spentPence;
  let stopped: string | null = null;
  for (const [index, c] of todo.entries()) {
    const trial = await agent(c, { suite: 'scoping', trial: 1, k: 1 });
    const run = trial.output as CaseRun;
    runs.set(c.id, run);
    spentPence += trial.spentPence ?? 0;
    const verdict = guard.add(trial.spentPence ?? 0);
    console.log(`case ${index + 1}/${todo.length} ${c.id}: ${run.error ? `error: ${run.error}` : 'done'}`);
    if (verdict.stop) {
      stopped = verdict.stop;
      console.log(`stopped: ${verdict.stop}`);
      break;
    }
  }
  unhook();
  const errored = [...runs.values()].filter((r) => r.error).length;
  const measures = measuresOf(cases, runs);
  const ranOn = new Date().toISOString().slice(0, 10);
  const report = {
    runId,
    ranOn,
    cases: cases.length,
    ran: runs.size,
    errored,
    spentPence,
    stopped,
    measures,
    runs: [...runs.values()],
  };
  mkdirSync(out, { recursive: true });
  const file = path.join(out, `${runId}.json`);
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ ...measures, spentPence, errored, report: file }, null, 2));

  if (recordBaseline) {
    if (stopped || runs.size !== cases.length || errored > 0)
      throw new Error('the baseline is recorded only from a complete run with no errored case');
    const baseline = {
      status: 'recorded',
      runId,
      ranOn,
      cases: cases.length,
      errored,
      spentPence,
      metrics: measures,
      sideAnswerReason:
        'no frozen case carries a side question, so the replay has nothing to answer beside the scoping',
    };
    writeFileSync(SCOPING_BENCH_BASELINE, `${JSON.stringify(baseline, null, 2)}\n`);
    console.log(`baseline recorded: ${SCOPING_BENCH_BASELINE}`);
  }
  process.exit(stopped ? 3 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
