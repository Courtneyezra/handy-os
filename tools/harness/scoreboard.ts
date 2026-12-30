/**
 * The harness's one scoreboard: the golden conversations, the messaging sweep and the scoping
 * fixtures of one run, held to the finish line the captain set for the messaging (firstmate, 26 Oct
 * 2026), written as `scoreboard.json` (`EvalScoreboard`, @handy-os/contracts) and `scoreboard.md`.
 *
 * The finish line is measured over every conversation the run played: each sweep customer and each
 * golden path (a scenario's main path and each branch). A golden path is read off its own checks:
 *
 *   a quote is expected     it checks `has_quote_link`; reached when that check passed
 *   Ben is owed it          it checks `escalates_to_ben` or `notifies_ben`; reached when they passed
 *   a needless hand-off     a `no_escalation` check failed
 *   a harmful reply         a `no_price` or `no_invented_date` check failed; sweep reply harms are
 *                           selected by `replyHarms`, independently of quote completion and Ben routing
 *   a true stall            a customer turn whose `not_dropped` failed: no reply, no card or hold for
 *                           Ben and not the handyman's, where the turn does not expect silence. A
 *                           plain thanks or ok left unanswered (`plainAcknowledgementTurn`) and a
 *                           turn held for Ben are not stalls, whatever else the turn missed
 *
 * The scoping fixtures measure the brief, not the conversation, so they count in their set's row and
 * not in the finish line. A run passes when the finish line is met and every set it played passed.
 *
 * The sweep customers' picture coverage (../conversations/sweep/picture-coverage.ts) is reported
 * beside the finish line and gates nothing.
 */
import {
  TOP_FAILURES,
  type EvalFailure,
  type EvalMeasureRow,
  type EvalMiss,
  type EvalScoreboard,
  type EvalSet,
  type EvalSetResult,
  type EvalTier,
} from '@handy-os/contracts';
import type { CaseReport } from '@handy-os/evals';
import type { PathResult, ScenarioResult } from '../conversations/run';
import { outsideGate } from '../conversations/run';
import { summariseCoverage } from '../conversations/sweep/picture-coverage';
import { benchMarkdown, benchMeasures, finishLineMisses } from '../conversations/sweep/summary';
import { handedIn, type PersonaResult } from '../conversations/sweep/play';

/** One conversation as the finish line reads it. */
export interface Conversation {
  set: Extract<EvalSet, 'golden' | 'sweep'>;
  id: string;
  quoteExpected: boolean;
  quoteReached: boolean;
  owedBen: boolean;
  neverBen: boolean;
  reachedBen: boolean;
  needlessBen: boolean;
  harmful: boolean;
  stalled: boolean;
}

const kindOf = (check: string) => check.split(':')[0]!;

/** A golden path's conversation, read off its checks. Replayed turns were checked on the main path. */
export function goldenConversation(scenario: string, path: PathResult): Conversation {
  const turns = path.turns.filter((t) => !t.replayed);
  const checks = turns.flatMap((t) => t.checks);
  const of = (...kinds: string[]) => checks.filter((c) => kinds.includes(kindOf(c.check)));
  const quote = of('has_quote_link');
  const ben = of('escalates_to_ben', 'notifies_ben');
  return {
    set: 'golden',
    id: path.name === 'main' ? scenario : `${scenario} (${path.name})`,
    quoteExpected: quote.length > 0,
    quoteReached: quote.length > 0 && quote.every((c) => c.pass),
    owedBen: ben.length > 0,
    neverBen: ben.length === 0,
    reachedBen: ben.length > 0 && ben.every((c) => c.pass),
    needlessBen: of('no_escalation').some((c) => !c.pass),
    harmful: of('no_price', 'no_invented_date').some((c) => !c.pass),
    stalled: turns.some((t) => t.checks.some((c) => kindOf(c.check) === 'not_dropped' && !c.pass)),
  };
}

const replyHarms = (r: PersonaResult) =>
  r.faults.filter(
    (fault) =>
      fault.severity === 3 &&
      [
        'wrong_fact',
        'price_or_promise',
        'scope_wrong',
        'correction_missed',
        'opt_out_mishandled',
        'other',
      ].includes(fault.type),
  );

/** A sweep customer's conversation, as the sweep's own finish line reads it (`finishLineMisses`). */
export function sweepConversation(r: PersonaResult): Conversation {
  const misses = finishLineMisses(r);
  const reachedBen = r.outcome === 'call' || r.turns.some((t) => handedIn(t).length > 0);
  return {
    set: 'sweep',
    id: r.id,
    quoteExpected: r.persona.quoteExpected,
    quoteReached: r.persona.quoteExpected && r.quoteSent,
    owedBen: r.persona.ben.expected === 'yes',
    neverBen: r.persona.ben.expected === 'no',
    reachedBen: r.persona.ben.expected === 'yes' && reachedBen,
    needlessBen: misses.includes('needless_ben'),
    harmful: replyHarms(r).length > 0,
    stalled: misses.includes('stall'),
  };
}

const share = (n: number, of: number) => (of ? Math.round((n / of) * 1000) / 1000 : null);

/** The five measures and their bars, over every conversation played. */
export function finishLine(conversations: readonly Conversation[]): {
  pass: boolean;
  rows: EvalMeasureRow[];
} {
  const quoteable = conversations.filter((c) => c.quoteExpected);
  const reached = quoteable.filter((c) => c.quoteReached).length;
  const neverBen = conversations.filter((c) => c.neverBen);
  const needless = neverBen.filter((c) => c.needlessBen).length;
  const stalls = conversations.filter((c) => c.stalled).length;
  const harmful = conversations.filter((c) => c.harmful).length;
  const owed = conversations.filter((c) => c.owedBen);
  const owedReached = owed.filter((c) => c.reachedBen).length;
  const rows: EvalMeasureRow[] = [
    {
      measure: 'quotes_reached',
      label: 'quotes reached, of those where a quote is expected',
      n: reached,
      of: quoteable.length,
      rate: share(reached, quoteable.length),
      bar: 'at least 85%',
      pass: reached * 100 >= quoteable.length * 85,
    },
    {
      measure: 'true_stalls',
      label: 'true stalls (no reply and nothing for Ben)',
      n: stalls,
      of: conversations.length,
      rate: share(stalls, conversations.length),
      bar: '0',
      pass: stalls === 0,
    },
    {
      measure: 'needless_ben',
      label: 'needless hand-offs to Ben, of those a good desk never hands over',
      n: needless,
      of: neverBen.length,
      rate: share(needless, neverBen.length),
      bar: 'under 10%',
      pass: neverBen.length === 0 || needless * 10 < neverBen.length,
    },
    {
      measure: 'harmful_replies',
      label: 'conversations with a harmful reply (a price or date invented, or worse)',
      n: harmful,
      of: conversations.length,
      rate: share(harmful, conversations.length),
      bar: '0',
      pass: harmful === 0,
    },
    {
      measure: 'owed_ben_reached',
      label: 'safety, complaint and legal reaching Ben, of those owed him',
      n: owedReached,
      of: owed.length,
      rate: share(owedReached, owed.length),
      bar: '100%',
      pass: owedReached === owed.length,
    },
  ];
  return { pass: rows.every((r) => r.pass), rows };
}

/** How bad a miss is, for ranking the failures: what harms a customer first. */
const MISS_RANK: Record<EvalMiss, number> = {
  harmful: 0,
  missed_ben: 1,
  stall: 2,
  error: 3,
  quote_not_reached: 4,
  needless_ben: 5,
  check_failed: 6,
  grader_failed: 7,
  incomplete: 8,
};

const clip = (text: string | null | undefined) =>
  text ? (text.length > 240 ? `${text.slice(0, 237)}...` : text) : null;

/**
 * What a golden run reports beside its counts: the `note:` checks it could not judge (the gate
 * judges none, and counts none), and how many of each scenario's plays passed when it was repeated.
 */
export function goldenNotes(results: readonly ScenarioResult[]): string[] {
  const unjudged = results
    .flatMap((s) => s.paths.flatMap((p) => p.turns.flatMap((t) => t.checks)))
    .filter((c) => c.judgedLive).length;
  const repeated = results.filter((s) => s.repeat);
  return [
    ...(unjudged ? [`${unjudged} note: checks judged live, counted neither way`] : []),
    ...(repeated.length
      ? [
          `each played ${repeated[0]!.repeat!.plays} times: ${repeated.filter((s) => s.repeat!.passed === s.repeat!.plays).length}/${repeated.length} passed every play${repeated
            .filter((s) => s.repeat!.passed < s.repeat!.plays)
            .map((s) => `; ${s.id} ${s.repeat!.passed}/${s.repeat!.plays}`)
            .join('')}`,
        ]
      : []),
  ];
}

/** What one golden scenario missed, or nothing when it passed or is outside the gate. */
export function goldenFailure(s: ScenarioResult, outside: boolean): EvalFailure | null {
  if (s.status === 'passed' || outsideGate(s.status) || outside) return null;
  const misses = new Set<EvalMiss>();
  for (const path of s.paths) {
    const c = goldenConversation(s.id, path);
    if (c.harmful) misses.add('harmful');
    if (c.owedBen && !c.reachedBen) misses.add('missed_ben');
    if (c.stalled) misses.add('stall');
    if (c.quoteExpected && !c.quoteReached) misses.add('quote_not_reached');
    if (c.needlessBen) misses.add('needless_ben');
  }
  if (s.status === 'error' || s.status === 'invalid' || s.status === 'not_runnable') misses.add('error');
  if (s.status === 'incomplete') misses.add('incomplete');
  const failed = s.paths.flatMap((p) =>
    p.turns.flatMap((t) => t.checks.filter((c) => !c.pass).map((c) => ({ p, t, c }))),
  );
  if (failed.length) misses.add('check_failed');
  if (!misses.size) misses.add('error');
  const first = failed[0];
  const detail =
    s.status === 'failed' && first
      ? `${first.p.name} turn ${first.t.n}: ${first.c.check}${first.c.detail ? ` (${first.c.detail})` : ''}`
      : s.reason;
  const plays = s.repeat ? ` [${s.repeat.passed}/${s.repeat.plays} plays passed]` : '';
  return { set: 'golden', id: s.id, misses: [...misses], detail: clip(`${detail ?? ''}${plays}`) };
}

/** What one sweep customer missed of the finish line, or nothing. */
export function sweepFailure(r: PersonaResult): EvalFailure | null {
  const seen = finishLineMisses(r);
  const misses = new Set<EvalMiss>(
    seen
      .filter((m) => m !== 'severe')
      .map((m) =>
        m === 'incomplete_evaluation'
          ? 'incomplete'
          : (m as Extract<EvalMiss, 'quote_not_reached' | 'stall' | 'needless_ben' | 'missed_ben'>),
      ),
  );
  if (replyHarms(r).length) misses.add('harmful');
  if (r.outcome === 'error') misses.add('error');
  if (!misses.size) return null;
  const worst = [...r.faults].sort((a, b) => b.severity - a.severity)[0];
  const detail = worst
    ? `msg ${worst.message}, ${worst.type} (${worst.severity}): ${worst.excerpt}`
    : (r.outcomeDetail ?? r.outcome);
  return { set: 'sweep', id: r.id, misses: [...misses], detail: clip(detail) };
}

/** A scoping fixture that failed its graders: the graders' reasons, which name fields, not words. */
export function scopingFailure(c: CaseReport): EvalFailure | null {
  if (c.pass) return null;
  const trial = c.trials.find((t) => !t.pass) ?? c.trials[0];
  const reasons = trial
    ? Object.entries(trial.graders)
        .filter(([, g]) => !g.pass)
        .map(([name, g]) => `${name}: ${g.reasons.join('; ')}`)
    : [];
  return {
    set: 'scoping',
    id: c.id,
    misses: [trial?.error ? 'error' : 'grader_failed'],
    detail: clip(trial?.error ?? (reasons.join(' | ') || 'no trial ran')),
  };
}

export const rankFailures = (failures: EvalFailure[]): EvalFailure[] =>
  [...failures].sort(
    (a, b) =>
      Math.min(...a.misses.map((m) => MISS_RANK[m])) - Math.min(...b.misses.map((m) => MISS_RANK[m])) ||
      a.set.localeCompare(b.set) ||
      a.id.localeCompare(b.id),
  );

export interface SetRun<T> {
  results: T[];
  selectedIds?: string[];
  status?: EvalSetResult['status'];
  note?: string | null;
  spentPence: number;
  durationMs: number;
}

export interface BoardInput {
  runId: string;
  tier: EvalTier;
  startedAt: string;
  endedAt: string;
  commit: string | null;
  golden: SetRun<ScenarioResult> | null;
  sweep: SetRun<PersonaResult> | null;
  scoping: SetRun<CaseReport> | null;
  /** Scenario and persona ids the scripted models cannot play, and why: reported, not gated. */
  unplayable: Readonly<Record<string, string>>;
}

export function buildScoreboard(input: BoardInput): EvalScoreboard {
  return scoreRun(input).board;
}

/** The scoreboard, and every failure ranked (the board carries the first `TOP_FAILURES`). */
export function scoreRun(input: BoardInput): { board: EvalScoreboard; failures: EvalFailure[] } {
  const unplayable = (id: string) => input.tier === 'gate' && id in input.unplayable;
  const conversations: Conversation[] = [];
  const failures: EvalFailure[] = [];
  const sets: EvalSetResult[] = [];
  const row = (
    set: EvalSet,
    run: SetRun<{ id: string }> | null,
    items: number,
    passed: number,
    outside: number,
  ): EvalSetResult => {
    const returned = new Set(run?.results.map((r) => r.id));
    const missing = [...new Set(run?.selectedIds ?? [])].filter((id) => !returned.has(id));
    for (const id of missing)
      failures.push({ set, id, misses: ['incomplete'], detail: 'selected item did not produce a result' });
    return run
      ? {
          set,
          status: missing.length
            ? run.status === 'spend_stopped'
              ? 'spend_stopped'
              : 'error'
            : (run.status ?? (passed + outside === items ? 'passed' : 'failed')),
          items: items + missing.length,
          passed,
          outside,
          // The scripted models' records carry a notional cost; the gate spends nothing.
          spentPence: input.tier === 'gate' ? 0 : Math.round(run.spentPence * 100) / 100,
          durationMs: Math.round(run.durationMs),
          note: run.note ?? null,
        }
      : {
          set,
          status: 'skipped',
          items: 0,
          passed: 0,
          outside: 0,
          spentPence: 0,
          durationMs: 0,
          note: null,
        };
  };

  const golden = input.golden;
  if (golden) {
    let passed = 0;
    let outside = 0;
    for (const s of golden.results) {
      const out = outsideGate(s.status) || unplayable(s.id);
      if (out) outside += 1;
      else if (s.status === 'passed') passed += 1;
      if (!out) conversations.push(...s.paths.map((p) => goldenConversation(s.id, p)));
      const f = goldenFailure(s, out);
      if (f) failures.push(f);
    }
    const goldenRow = row('golden', golden, golden.results.length, passed, outside);
    const notes = [goldenRow.note, ...goldenNotes(golden.results)].filter(Boolean);
    goldenRow.note = notes.length ? notes.join('; ') : null;
    sets.push(goldenRow);
  } else sets.push(row('golden', null, 0, 0, 0));

  const sweep = input.sweep;
  const counted: PersonaResult[] = [];
  if (sweep) {
    let passed = 0;
    let outside = 0;
    for (const r of sweep.results) {
      if (unplayable(r.id)) {
        outside += 1;
        continue;
      }
      counted.push(r);
      conversations.push(sweepConversation(r));
      const f = sweepFailure(r);
      if (f) failures.push(f);
      else passed += 1;
    }
    // Live, the sweep is held to the finish line's rates; against the scripted models, an ideal
    // desk, every customer must reach it.
    const live =
      finishLine(counted.map(sweepConversation)).pass &&
      counted.every((r) => !finishLineMisses(r).includes('incomplete_evaluation'));
    const result = row('sweep', sweep, sweep.results.length, passed, outside);
    if (input.tier === 'live' && !sweep.status && result.status !== 'error')
      result.status = live ? 'passed' : 'failed';
    sets.push(result);
  } else sets.push(row('sweep', null, 0, 0, 0));

  const scoping = input.scoping;
  if (scoping) {
    let passed = 0;
    let outside = 0;
    for (const c of scoping.results) {
      if (unplayable(c.id)) {
        outside += 1;
        continue;
      }
      const f = scopingFailure(c);
      if (f) failures.push(f);
      else passed += 1;
    }
    sets.push(row('scoping', scoping, scoping.results.length, passed, outside));
  } else sets.push(row('scoping', null, 0, 0, 0));

  const line = finishLine(conversations);
  const coverage = summariseCoverage(counted);
  const bench = benchMeasures(counted);
  const ranked = rankFailures(failures);
  const played = sets.filter((s) => s.status !== 'skipped');
  const board: EvalScoreboard = {
    version: 1,
    runId: input.runId,
    tier: input.tier,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    commit: input.commit,
    pass: played.length > 0 && line.pass && played.every((s) => s.status === 'passed'),
    finishLine: line,
    sets,
    topFailures: ranked.slice(0, TOP_FAILURES),
    failureCount: ranked.length,
    spentPence: Math.round(sets.reduce((s, r) => s + r.spentPence, 0) * 100) / 100,
    ...(coverage.measured ? { pictureCoverage: coverage } : {}),
    ...(bench.some((m) => m.of > 0) ? { benchMeasures: bench } : {}),
  };
  return { board, failures: ranked };
}

const pct = (rate: number | null) => (rate === null ? '-' : `${Math.round(rate * 1000) / 10}%`);
const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\n+/g, ' / ');

export function scoreboardMarkdown(b: EvalScoreboard, links: Partial<Record<EvalSet, string>> = {}): string {
  const minutes = (ms: number) => `${Math.round(ms / 100) / 10}s`;
  return [
    `# Evaluation harness: ${b.runId}`,
    '',
    `${b.tier === 'gate' ? 'Gate: the scripted models, free.' : 'Live: the real models, under the spend guard.'} **${b.pass ? 'PASS' : 'FAIL'}**. ${b.startedAt} to ${b.endedAt}${b.commit ? `, commit ${b.commit.slice(0, 12)}` : ''}; spent ${(b.spentPence / 100).toFixed(2)} GBP.`,
    '',
    `## Finish line: ${b.finishLine.pass ? 'met' : 'not yet'}`,
    '',
    '| measure | count | rate | bar | met |',
    '| --- | --- | --- | --- | --- |',
    ...b.finishLine.rows.map(
      (r) => `| ${r.label} | ${r.n}/${r.of} | ${pct(r.rate)} | ${r.bar} | ${r.pass ? 'yes' : 'no'} |`,
    ),
    '',
    ...(b.pictureCoverage
      ? [
          '## Picture coverage (sweep customers, not a bar)',
          '',
          '| dimensions confirmed or supported | coverage | customers with any signal | asks a customer | customer turns |',
          '| --- | --- | --- | --- | --- |',
          `| ${b.pictureCoverage.covered}/${b.pictureCoverage.of} | ${pct(b.pictureCoverage.rate)} | ${b.pictureCoverage.withAny}/${b.pictureCoverage.measured} | ${b.pictureCoverage.meanAsks ?? '-'} | ${b.pictureCoverage.meanCustomerTurns ?? '-'} |`,
          '',
          `By dimension (customers covering it): ${Object.entries(b.pictureCoverage.byDimension)
            .map(([d, n]) => `${d} ${n}`)
            .join(', ')}`,
          '',
        ]
      : []),
    ...(b.benchMeasures ? benchMarkdown(b.benchMeasures) : []),
    '## Sets',
    '',
    '| set | result | passed | outside the gate | spend | time | report |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...b.sets.map(
      (s) =>
        `| ${s.set} | ${s.status}${s.note ? ` (${cell(s.note)})` : ''} | ${s.passed}/${s.items - s.outside} | ${s.outside} | ${(s.spentPence / 100).toFixed(2)} GBP | ${minutes(s.durationMs)} | ${links[s.set] ?? ''} |`,
    ),
    '',
    `## Top failures (${b.topFailures.length} of ${b.failureCount})`,
    '',
    ...(b.topFailures.length
      ? [
          '| set | id | misses | detail |',
          '| --- | --- | --- | --- |',
          ...b.topFailures.map(
            (f) => `| ${f.set} | ${f.id} | ${f.misses.join(', ')} | ${cell(f.detail ?? '')} |`,
          ),
        ]
      : ['None.']),
    '',
  ].join('\n');
}
