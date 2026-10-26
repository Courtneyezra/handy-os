/**
 * Plays each scenario's main path and branches (./harness.ts), judges every reply (./judge.ts) and
 * reads the checks off what each turn produced (./checks.ts).
 */
import type { ModelClient } from '@handy-os/agents';
import { evaluate, type CheckResult } from './checks';
import { openPlay, UnplayableTurn, type Play, type TranscriptLine } from './harness';
import { judgeReply } from './judge';
import { unbuildable } from './history';
import { notRunnable, parseCheck, type Check, type Scenario, type Turn } from './scenario';

export interface TurnResult {
  /** The turn's number on its path, from 1. */
  n: number;
  /** A turn of the main path played again at the start of a branch: observed, not judged or checked again. */
  replayed: boolean;
  customer: string[];
  /** What happened instead of a customer message: an action or an event. */
  action: string | null;
  replies: string[];
  /** The case router's reading of the burst, for reading a turn back. */
  router: string[];
  /** What the desk recorded about the turn's runs. */
  desk: string[];
  judge: { score: number; reason: string } | null;
  checks: CheckResult[];
  error: string | null;
}

export interface PathResult {
  name: string;
  turns: TurnResult[];
  transcript: TranscriptLine[];
  error: string | null;
  /** The turn the path stopped at because the runner cannot play it yet, and why. */
  unplayable: string | null;
  /** What the setup put on record before the scenario's clock. */
  setup: string[];
}

export type ScenarioStatus =
  | 'passed'
  | 'failed'
  | 'incomplete'
  | 'error'
  | 'not_runnable'
  | 'invalid'
  | 'spend_stopped'
  | 'pending_captain';

/** A scenario waiting on the captain is reported but neither played nor counted against the run. */
export const outsideGate = (status: ScenarioStatus) => status === 'pending_captain';

export interface ScenarioResult {
  id: string;
  title: string;
  status: ScenarioStatus;
  reason: string | null;
  paths: PathResult[];
  checks: { passed: number; total: number };
  judge: { mean: number | null; min: number | null };
  spentPence: number;
}

export interface RunHooks {
  client: ModelClient & { stopped: () => string | null };
  spentPence: () => number;
  /** Told the turn about to be played: the scripted models read its sample. */
  beforeTurn?: (turn: Turn) => void;
  /** Told of the play that is open, so an interrupted run can close its database. */
  onPlay?: (play: Play | null) => void;
  log?: (line: string) => void;
}

/**
 * The paths a scenario is played on: the main one, then each branch, each with the scenario it is
 * built from (a branch's own open cases in place of the setup's).
 */
export function pathsOf(
  s: Scenario,
): { name: string; turns: Turn[]; replayed: number; scenario: Scenario }[] {
  return [
    { name: 'main', turns: s.turns, replayed: 0, scenario: s },
    ...s.branches.map((b) => ({
      name: `branch from turn ${b.from_turn}${b.name || b.title ? `: ${b.name ?? b.title}` : ''}`,
      turns: [...s.turns.slice(0, b.from_turn), ...b.turns],
      replayed: b.from_turn,
      scenario: b.open_cases ? { ...s, setup: { ...s.setup, open_cases: b.open_cases } } : s,
    })),
  ];
}

/** The quote's checks, which a `one_question_first` turn defers when its reply asks one question instead. */
const QUOTE_CHECKS = new Set<Check['kind']>([
  'quote_promised',
  'quote_drafted',
  'quote_lines',
  'rate_card_priced',
]);

/**
 * The turn's own checks, and the scenario's global ones when the desk itself wrote a reply. `deferred`:
 * the reply asked its one question after the postcode (ruling 268), so the quote's checks wait for the
 * `if_asked` turn and this one asks one question at most.
 */
const checksFor = (turn: Turn, s: Scenario, replied: boolean, deferred = false): Check[] => {
  const own = deferred
    ? [
        ...turn.expect.checks.filter((c) => !QUOTE_CHECKS.has(c.kind) && c.kind !== 'max_questions'),
        parseCheck('max_questions:1'),
      ]
    : turn.expect.checks;
  const voiced = replied && !turn.expect.sender;
  const global = voiced ? s.global_checks.filter((g) => !own.some((c) => c.text === g.text)) : [];
  return [...own, ...global];
};

const happening = (turn: Turn): string | null =>
  'action' in turn
    ? turn.action
    : 'advanceMs' in turn
      ? turn.event
      : 'unsupported' in turn
        ? turn.unsupported
        : null;

export async function runScenario(s: Scenario, hooks: RunHooks): Promise<ScenarioResult> {
  const startPence = hooks.spentPence();
  const result: ScenarioResult = {
    id: s.id,
    title: s.title,
    status: 'passed',
    reason: null,
    paths: [],
    checks: { passed: 0, total: 0 },
    judge: { mean: null, min: null },
    spentPence: 0,
  };
  if (s.pending_captain) return { ...result, status: 'pending_captain', reason: s.pending_captain };
  const blocked = pathsOf(s)
    .map((path) => notRunnable(path.scenario, unbuildable))
    .find(Boolean);
  if (blocked) return { ...result, status: 'not_runnable', reason: blocked };
  for (const path of pathsOf(s)) {
    if (hooks.client.stopped()) break;
    hooks.log?.(`${s.id}: ${path.name}`);
    const out: PathResult = {
      name: path.name,
      turns: [],
      transcript: [],
      error: null,
      unplayable: null,
      setup: [],
    };
    result.paths.push(out);
    let play: Play | null = null;
    try {
      play = await openPlay(path.scenario, hooks.client);
      hooks.onPlay?.(play);
      out.setup = [...play.setupNotes];
      // The turn before asked its one question after the postcode in place of the quote (ruling 268).
      let asked = false;
      for (const [i, turn] of path.turns.entries()) {
        if (hooks.client.stopped()) break;
        const replayed = i < path.replayed;
        if ('ifAsked' in turn && turn.ifAsked && !asked) {
          hooks.log?.(`  turn ${i + 1}: not played; the turn before asked nothing in place of the quote`);
          continue;
        }
        hooks.beforeTurn?.(turn);
        let played: Awaited<ReturnType<Play['turn']>>;
        try {
          played = await play.turn(turn, path.turns[i + 1]);
        } catch (e) {
          if (!(e instanceof UnplayableTurn)) throw e;
          out.unplayable = `turn ${i + 1}: ${e.message}`;
          hooks.log?.(`  turn ${i + 1}: not playable yet (${e.message}); the path stops here`);
          break;
        }
        const { observation, error } = played;
        const replies = observation.replies.map((r) => r.body);
        const customer = 'customer' in turn ? turn.customer : [];
        let judge: TurnResult['judge'] = null;
        let judgeError: string | null = null;
        if (!replayed && replies.length && !turn.expect.sender && !hooks.client.stopped())
          try {
            judge = await judgeReply(hooks.client, {
              brief: s.judge,
              conversation: play.transcript.slice(0, -replies.length),
              customer: 'customer' in turn ? customer.join('\n') : `[${happening(turn)}]`,
              sample: turn.expect.sample,
              reply: replies.join('\n\n'),
            });
            if (!judge) judgeError = 'the judge gave no usable score';
          } catch (e) {
            judgeError = `the judge failed: ${e instanceof Error ? e.message : String(e)}`;
          }
        asked =
          !!turn.expect.one_question_first &&
          evaluate(parseCheck('asks_question'), { ...observation, judge }).pass;
        const checks = replayed
          ? []
          : checksFor(turn, s, replies.length > 0, asked).map((c) => evaluate(c, { ...observation, judge }));
        out.turns.push({
          n: i + 1,
          replayed,
          customer,
          action: happening(turn),
          replies,
          router: observation.routerReadings,
          desk: observation.deskRuns,
          judge,
          checks,
          error: [error, judgeError].filter(Boolean).join('; ') || null,
        });
        const failed = checks.filter((c) => !c.pass).map((c) => c.check);
        hooks.log?.(
          `  turn ${i + 1}${replayed ? ' (replayed)' : ''}: ${replies.length} sends${judge ? `, tone ${judge.score}/5` : ''}${failed.length ? `; failed ${failed.join(', ')}` : ''}`,
        );
      }
      out.transcript = [...play.transcript];
    } catch (e) {
      out.error = e instanceof Error ? e.message : String(e);
      if (play) out.transcript = [...play.transcript];
    } finally {
      hooks.onPlay?.(null);
      await play?.close();
    }
  }
  const all = result.paths.flatMap((p) => p.turns.flatMap((t) => t.checks));
  const scores = result.paths.flatMap((p) => p.turns.flatMap((t) => (t.judge ? [t.judge.score] : [])));
  result.checks = { passed: all.filter((c) => c.pass).length, total: all.length };
  result.judge = {
    mean: scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10 : null,
    min: scores.length ? Math.min(...scores) : null,
  };
  result.spentPence = hooks.spentPence() - startPence;
  const stop = hooks.client.stopped();
  const broken = result.paths
    .map((p) => {
      const turn = p.turns.find((t) => t.error);
      return p.error ? `${p.name}: ${p.error}` : turn ? `${p.name}: turn ${turn.n}: ${turn.error}` : null;
    })
    .find((error) => error !== null);
  if (stop) {
    result.status = 'spend_stopped';
    result.reason = stop;
  } else if (broken) {
    result.status = 'error';
    result.reason = broken;
  } else {
    const unplayable = result.paths.filter((p) => p.unplayable).map((p) => `${p.name}: ${p.unplayable}`);
    if (result.checks.passed < result.checks.total) result.status = 'failed';
    else if (unplayable.length) result.status = 'incomplete';
    if (unplayable.length) result.reason = `stopped at a turn not playable yet: ${unplayable.join('; ')}`;
  }
  return result;
}
