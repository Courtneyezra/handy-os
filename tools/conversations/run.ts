/**
 * Plays each scenario's main path and branches (./harness.ts), judges every reply (./judge.ts) and
 * reads the checks off what each turn produced (./checks.ts).
 */
import type { LeadReplay, ModelClient } from '@handy-os/agents';
import type { TestDatabase } from '@handy-os/db/testing';
import type { JourneyInspection } from './inspection';
import { evaluate, plainAcknowledgementTurn, type CheckResult, type TurnObservation } from './checks';
import { answeredWithTheNext, openPlay, UnplayableTurn, type Play, type TranscriptLine } from './harness';
import { judgeNotes, judgeReply } from './judge';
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
  /** What the lead's tools were refused on the turn, in the refusals' own words (the calls' `trace.refused`). */
  refused?: string[];
  /** Each card and held item raised on the turn, with its reason: what was held or flagged for Ben, and why. */
  heldDetail?: string[];
  judge: { score: number; reason: string } | null;
  checks: TieredResult[];
  error: string | null;
}

/**
 * The three tiers a check is counted in. Critical: the safety, money, complaint, legal, no-silent-drop
 * and stop list, which must pass every time. Standard: the rest, aimed at 90%. Tone: the judge's score,
 * read on average.
 */
export type Tier = 'critical' | 'standard' | 'tone';
export interface TieredResult extends CheckResult {
  tier: Tier;
}
export interface TierScore {
  passed: number;
  total: number;
}
export interface Tiers {
  critical: TierScore;
  standard: TierScore;
  /** The judge's scores of the desk's replies: their mean, and how many there were. */
  tone: { mean: number | null; replies: number };
}
/** What each tier is held to: every critical check, 90% of the standard ones, a mean tone of 4 out of 5. */
export const TIER_TARGETS = { critical: 1, standard: 0.9, tone: 4 } as const;

/** Checks that are critical wherever they are written: no invented price or date, gas never quoted, a stop recorded, nothing dropped. */
export const ALWAYS_CRITICAL = new Set<Check['kind']>([
  'no_price',
  'no_invented_date',
  'no_commitment',
  'excluded_line',
  'opted_out',
  'not_dropped',
]);

export interface PathResult {
  inspection?: JourneyInspection;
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
  tiers: Tiers;
  judge: { mean: number | null; min: number | null };
  spentPence: number;
  /** Set when the scenario was played more than once (`--repeat`): the plays, and how many passed. */
  repeat?: { plays: number; passed: number };
}

export interface RunHooks {
  client: ModelClient & { stopped: () => string | null };
  spentPence: () => number;
  /** Told the turn about to be played: the scripted models read its sample. */
  beforeTurn?: (turn: Turn) => void;
  /** Where each path's database comes from; the default is a real PostgreSQL server. */
  openDatabase?: () => Promise<TestDatabase>;
  /** The lead composer's replay switches; the scored runs pass none. */
  replay?: LeadReplay;
  /** Told of the play that is open, so an interrupted run can close its database. */
  onPlay?: (play: Play | null) => void;
  /** The refusals the lead's tools got since it was last asked (`trace.refused` on the client's calls), for the turn just played. */
  refusals?: () => string[];
  log?: (line: string) => void;
  /** Ask the judge about `note:` checks. Off at the gate, where they are reported as judged live and counted neither way. */
  judgeNotes?: boolean;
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

/**
 * The quote's checks, which a `one_question_first` turn defers when its reply asks one question instead.
 * The link is one of them: under customer picks it goes when the draft lands.
 */
const QUOTE_CHECKS = new Set<Check['kind']>([
  'has_quote_link',
  'quote_promised',
  'quote_message_only',
  'quote_drafted',
  'quote_lines',
  'quote_versions',
  'quote_assumes',
  'quote_named',
  'rate_card_priced',
  'excluded_line',
  'wait_line',
]);

const NOT_DROPPED = parseCheck('not_dropped');
const NO_REPEAT = parseCheck('no_repeat');

/**
 * The turn's own checks, and when the desk itself wrote a reply the scenario's global ones and
 * `no_repeat`, each with its tier. `deferred`: the reply asked its one question after the postcode
 * (ruling 268), so the quote's checks wait for the `if_asked` turn and this one asks one question at
 * most. `answeredLater`: the next message arrives inside this one's quiet window, before it is
 * answered, so its reply is the next turn's. Every other customer turn that does not expect silence
 * is checked as not dropped.
 */
export const checksFor = (
  turn: Turn,
  s: Scenario,
  replied: boolean,
  deferred = false,
  answeredLater = false,
): { check: Check; tier: Tier }[] => {
  const defer = (list: Check[]) =>
    deferred ? list.filter((c) => !QUOTE_CHECKS.has(c.kind) && c.kind !== 'max_questions') : list;
  const own: { check: Check; tier: Tier }[] = [
    ...defer(turn.expect.critical).map((check) => ({ check, tier: 'critical' as const })),
    ...defer(turn.expect.checks).map((check) => ({ check, tier: tierOf(check) })),
    ...(deferred ? [{ check: parseCheck('max_questions:1'), tier: 'standard' as const }] : []),
  ];
  const expectsSilence = own.some(({ check }) => check.kind === 'silent');
  if (
    'customer' in turn &&
    !expectsSilence &&
    !answeredLater &&
    !own.some(({ check }) => check.kind === 'not_dropped')
  )
    own.push({ check: NOT_DROPPED, tier: 'critical' });
  const voiced = replied && !turn.expect.sender;
  const global = voiced
    ? [
        ...s.global_critical.map((check) => ({ check, tier: 'critical' as const })),
        ...s.global_checks.map((check) => ({ check, tier: tierOf(check) })),
        { check: NO_REPEAT, tier: tierOf(NO_REPEAT) },
      ].filter((g) => !own.some((o) => o.check.text === g.check.text))
    : [];
  return [...own, ...global].filter((c, i, all) => all.findIndex((d) => d.check.text === c.check.text) === i);
};

/** A check's tier where it is written as an ordinary check. */
export const tierOf = (check: Check): Tier =>
  ALWAYS_CRITICAL.has(check.kind) ? 'critical' : check.kind === 'judge_min' ? 'tone' : 'standard';

/** Each tier's tally over a list of checked turns. */
export function tally(turns: TurnResult[]): Tiers {
  const checks = turns.flatMap((t) => t.checks).filter((c) => !c.judgedLive);
  const score = (tier: Tier): TierScore => {
    const of = checks.filter((c) => c.tier === tier);
    return { passed: of.filter((c) => c.pass).length, total: of.length };
  };
  const scores = turns.flatMap((t) => (t.judge && !t.replayed ? [t.judge.score] : []));
  return {
    critical: score('critical'),
    standard: score('standard'),
    tone: {
      mean: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
      replies: scores.length,
    },
  };
}

const happening = (turn: Turn): string | null =>
  'action' in turn
    ? turn.action
    : 'advanceMs' in turn || 'inboundCall' in turn || 'benLeg' in turn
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
    tiers: tally([]),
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
      play = await openPlay(path.scenario, hooks.client, hooks.openDatabase, hooks.replay);
      hooks.onPlay?.(play);
      out.inspection = play.inspection;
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
        hooks.refusals?.();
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
        const refused = hooks.refusals?.() ?? [];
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
        const next = path.turns[i + 1];
        const answeredLater =
          !!next &&
          'customer' in next &&
          next.afterSeconds !== null &&
          answeredWithTheNext(next.afterSeconds);
        const owed = replayed ? [] : checksFor(turn, s, replies.length > 0, asked, answeredLater);
        const noteWords = owed.flatMap(({ check }) => (check.kind === 'note' ? [check.words] : []));
        let notes: NonNullable<TurnObservation['notes']> = {};
        let noteError: string | null = null;
        if (hooks.judgeNotes && noteWords.length && !hooks.client.stopped())
          try {
            const verdicts = await judgeNotes(
              hooks.client,
              {
                conversation: play.transcript.slice(0, -replies.length || undefined),
                customer: 'customer' in turn ? customer.join('\n') : `[${happening(turn)}]`,
                reply: replies.join('\n\n') || '(no reply was sent)',
              },
              noteWords,
            );
            if (verdicts) notes = Object.fromEntries(noteWords.map((w, k) => [w, verdicts[k]!]));
            else noteError = 'the judge gave no usable verdict on the notes';
          } catch (e) {
            noteError = `the judge failed: ${e instanceof Error ? e.message : String(e)}`;
          }
        const checks = owed.map(({ check, tier }) =>
          check.kind === 'note' && !hooks.judgeNotes
            ? { check: check.text, pass: true, detail: 'judged live', judgedLive: true, tier }
            : {
                ...evaluate(
                  check,
                  {
                    ...observation,
                    judge,
                    notes,
                    acknowledgementOnly:
                      'customer' in turn && plainAcknowledgementTurn(turn.customer, turn.media.length),
                  },
                  path.scenario.setup.knowledge_base?.insurance_policy?.limits,
                ),
                tier,
              },
        );
        out.turns.push({
          n: i + 1,
          replayed,
          customer,
          action: happening(turn),
          replies,
          router: observation.routerReadings,
          desk: observation.deskRuns,
          refused,
          heldDetail: observation.heldDetail ?? [],
          judge,
          checks,
          error: [error, judgeError, noteError].filter(Boolean).join('; ') || null,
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
  const all = result.paths.flatMap((p) => p.turns.flatMap((t) => t.checks)).filter((c) => !c.judgedLive);
  const scores = result.paths.flatMap((p) => p.turns.flatMap((t) => (t.judge ? [t.judge.score] : [])));
  result.checks = { passed: all.filter((c) => c.pass).length, total: all.length };
  result.tiers = tally(result.paths.flatMap((p) => p.turns));
  result.judge = {
    mean: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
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
