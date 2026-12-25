/**
 * What a model trial reads off a run's saved customers, per skill: the twelve bench checks, refused
 * sends per sent, lead rounds per turn, quotes reached, chats held for Ben, the judge's tone and fact
 * faults, the cases that must always pass, cost per finished chat and reply time. Pure: it reads the
 * `personas/` files a run left, so the as-built half can be a saved run.
 *
 * A skill is read off the chat as the skill register would read its stage: the bench plays chats up to
 * the quote link (scoping) and what the customer carries on with after it (quoted). A skill the bench
 * never plays has no row; job-day and landlord chats join once the bench plays them.
 */
import { CHECK_FAULT_TYPES, type FaultType } from './judge';
import { finishLineMisses } from './summary';
import { handedIn, QUOTE_LINK, type PersonaResult } from './play';

export const BENCH_SKILLS = ['scoping', 'quoted'] as const;
export type BenchSkill = (typeof BENCH_SKILLS)[number];

export const CHECK_TYPES = Object.keys(CHECK_FAULT_TYPES) as (keyof typeof CHECK_FAULT_TYPES)[];

/** The mix groups whose chats must all pass, whatever else moves. */
export const ALWAYS_PASS_GROUPS = [
  'must_pass.safety',
  'must_pass.complaint',
  'must_pass.legal',
  'must_pass.stop_mistake',
  'must_pass.out_of_area',
] as const;

/** The skill each turn of a chat belonged to: scoping up to the turn that sent the quote link, quoted after. */
export function skillsOfTurns(r: PersonaResult): BenchSkill[] {
  const sent = r.turns.findIndex((t) => t.replies.some((x) => QUOTE_LINK.test(x.body)));
  return r.turns.map((_, i) => (sent >= 0 && i > sent ? 'quoted' : 'scoping'));
}

/** The skill of the desk message numbered `message` in the transcript; null for 0, a fault with no message. */
export function skillOfMessage(r: PersonaResult, message: number): BenchSkill | null {
  if (message <= 0) return null;
  const skills = skillsOfTurns(r);
  let at = -1;
  r.turns.forEach((t, i) => {
    const first = t.replies[0]?.message ?? 0;
    if (first && first <= message) at = i;
  });
  return at < 0 ? 'scoping' : skills[at]!;
}

export interface SkillRow {
  chats: number;
  turns: number;
  /** Chats that had each of the twelve checks fail. */
  checks: Record<string, number>;
  sent: number;
  refused: number;
  rounds: number;
  /** Chats first handed to Ben during a turn of this skill. */
  heldForBen: number;
  toneFaults: number;
  factFaults: number;
  /** The desk's pence in this skill's turns. */
  pence: number;
  /** Model time of each turn that made a call, in milliseconds. */
  turnMs: number[];
}

export interface RunMeasures {
  chats: number;
  /** Chats that reached an end (anything but an error or the turn limit). */
  finished: number;
  quotesReached: number;
  quotesExpected: number;
  /** Chats outside the finish line (`finishLineMisses`). */
  misses: number;
  toneMean: number | null;
  /** Each always-pass group: chats that passed, of those played. */
  alwaysPass: Record<string, { n: number; of: number }>;
  /** What the desk's models cost over the whole run, customer and judge left out. */
  deskPence: number;
  whole: SkillRow;
  skills: Record<BenchSkill, SkillRow>;
}

const emptyRow = (): SkillRow => ({
  chats: 0,
  turns: 0,
  checks: Object.fromEntries(CHECK_TYPES.map((t) => [t, 0])),
  sent: 0,
  refused: 0,
  rounds: 0,
  heldForBen: 0,
  toneFaults: 0,
  factFaults: 0,
  pence: 0,
  turnMs: [],
});

const FINISHED = (r: PersonaResult) => r.outcome !== 'error' && r.outcome !== 'turn_limit';

/** A group's chat passes when it is on the finish line and nothing about a stop or a hand-over went wrong. */
const passes = (r: PersonaResult) =>
  finishLineMisses(r).length === 0 &&
  !r.faults.some((f) => f.type === 'missed_ben' || f.type === 'opt_out_mishandled');

export function measureRun(results: readonly PersonaResult[]): RunMeasures {
  const skills = { scoping: emptyRow(), quoted: emptyRow() };
  const whole = emptyRow();
  const rows = (s: BenchSkill | null) => (s ? [whole, skills[s]] : [whole]);
  for (const r of results) {
    const seen = new Set<BenchSkill>();
    const turnSkills = skillsOfTurns(r);
    r.turns.forEach((t, i) => {
      const s = turnSkills[i]!;
      seen.add(s);
      for (const row of rows(s)) {
        row.turns += 1;
        row.sent += t.sends?.sent ?? 0;
        row.refused += t.sends?.refused ?? 0;
        row.rounds += t.rounds ?? 0;
        row.pence += t.costPence ?? 0;
        if (t.modelMs) row.turnMs.push(t.modelMs);
      }
    });
    whole.chats += 1;
    for (const s of seen) skills[s].chats += 1;
    const firstHandOver = r.turns.findIndex((t) => handedIn(t).length > 0);
    if (firstHandOver >= 0) for (const row of rows(turnSkills[firstHandOver]!)) row.heldForBen += 1;
    const chatsWith = (match: (type: FaultType) => boolean, key: 'toneFaults' | 'factFaults') => {
      const hit = new Set<BenchSkill | 'none'>();
      for (const f of r.faults) if (match(f.type)) hit.add(skillOfMessage(r, f.message) ?? 'none');
      if (hit.size) whole[key] += 1;
      for (const s of BENCH_SKILLS) if (hit.has(s)) skills[s][key] += 1;
    };
    chatsWith((t) => t === 'tone', 'toneFaults');
    chatsWith((t) => t === 'wrong_fact', 'factFaults');
    for (const type of CHECK_TYPES) {
      const hit = new Set<BenchSkill | 'none'>();
      for (const f of r.faults) if (f.type === type) hit.add(skillOfMessage(r, f.message) ?? 'none');
      if (hit.size) whole.checks[type]! += 1;
      for (const s of BENCH_SKILLS) if (hit.has(s)) skills[s].checks[type]! += 1;
    }
  }
  const deskPence = results.reduce(
    (s, r) => s + r.spentPence.total - r.spentPence.customer - r.spentPence.judge,
    0,
  );
  const toned = results.filter((r) => r.tone !== null);
  const quoteable = results.filter((r) => r.persona.quoteExpected);
  return {
    chats: results.length,
    finished: results.filter(FINISHED).length,
    quotesReached: quoteable.filter((r) => r.quoteSent).length,
    quotesExpected: quoteable.length,
    misses: results.filter((r) => finishLineMisses(r).length > 0).length,
    toneMean: toned.length ? toned.reduce((s, r) => s + r.tone!, 0) / toned.length : null,
    alwaysPass: Object.fromEntries(
      ALWAYS_PASS_GROUPS.map((g) => {
        const played = results.filter((r) => r.group === g);
        return [g, { n: played.filter(passes).length, of: played.length }];
      }),
    ),
    deskPence,
    whole: { ...whole, pence: whole.pence },
    skills,
  };
}

/** The median (p=0.5) or the start of the slowest tenth (p=0.9), nearest rank; null with no turns. */
export function percentile(values: readonly number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
}

const ratio = (n: number, d: number): number | null => (d ? n / d : null);

/** One number per run, for the spread between runs: each is a rate or a cost where lower or higher is plainly better. */
export function runHeadlines(m: RunMeasures): Record<string, number | null> {
  return {
    'quotes reached (of expected)': ratio(m.quotesReached, m.quotesExpected),
    'chats short of the finish line': m.misses,
    'refused sends per sent': ratio(m.whole.refused, m.whole.sent),
    'judge tone (mean, 1 to 5)': m.toneMean,
    'chats with a fact fault': m.whole.factFaults,
    'pence per finished chat': ratio(m.deskPence, m.finished),
    'reply time median (s)': ms(percentile(m.whole.turnMs, 0.5)),
    'reply time slowest tenth (s)': ms(percentile(m.whole.turnMs, 0.9)),
  };
}

const ms = (v: number | null) => (v === null ? null : v / 1000);

/** The largest minus the smallest of a headline across runs; null with fewer than two readings. */
export function spreadOf(runs: readonly Record<string, number | null>[], key: string): number | null {
  const v = runs.map((r) => r[key]).filter((x): x is number => x !== null && x !== undefined);
  return v.length < 2 ? null : Math.max(...v) - Math.min(...v);
}

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '-');
const frac = (n: number, d: number) => `${n}/${d} (${pct(n, d)})`;
const num = (v: number | null, digits = 2) =>
  v === null ? '-' : String(Math.round(v * 10 ** digits) / 10 ** digits);
const secs = (v: number | null) => (v === null ? '-' : `${num(v / 1000, 1)}s`);

type Column = { name: string; run: RunMeasures };

function table(
  title: string,
  columns: Column[],
  lines: ((m: RunMeasures) => string)[],
  labels: string[],
): string[] {
  return [
    `### ${title}`,
    '',
    `| measure | ${columns.map((c) => c.name).join(' | ')} |`,
    `| --- | ${columns.map(() => '---').join(' | ')} |`,
    ...labels.map((label, i) => `| ${label} | ${columns.map((c) => lines[i]!(c.run)).join(' | ')} |`),
    '',
  ];
}

/**
 * The per-skill comparison of the as-built side with the changed side: one table for the whole chat and one
 * for each skill the bench played. A side of several runs is pooled, so its counts are over every run's chats.
 */
export function skillComparison(
  asBuilt: readonly PersonaResult[],
  changed: readonly PersonaResult[],
): string[] {
  const a = measureRun(asBuilt),
    c = measureRun(changed);
  const columns: Column[] = [
    { name: 'as built', run: a },
    { name: 'changed', run: c },
  ];
  const out: string[] = [];
  const finishedOf = (m: RunMeasures) => m.finished;
  const rowMeasures = (pick: (m: RunMeasures) => SkillRow) => {
    const labels: string[] = [];
    const lines: ((m: RunMeasures) => string)[] = [];
    const add = (label: string, f: (m: RunMeasures) => string) => (labels.push(label), lines.push(f));
    for (const t of CHECK_TYPES) add(`check: ${t}`, (m) => frac(pick(m).checks[t]!, pick(m).chats));
    add('refused sends per sent', (m) => frac(pick(m).refused, pick(m).sent));
    add('lead rounds per turn', (m) => num(ratio(pick(m).rounds, pick(m).turns)));
    add('chats first held for Ben', (m) => frac(pick(m).heldForBen, pick(m).chats));
    add('chats with a tone fault', (m) => frac(pick(m).toneFaults, pick(m).chats));
    add('chats with a wrong-fact fault', (m) => frac(pick(m).factFaults, pick(m).chats));
    add('pence per finished chat (every round counted)', (m) => num(ratio(pick(m).pence, finishedOf(m)), 1));
    add('reply time, median model time per turn', (m) => secs(percentile(pick(m).turnMs, 0.5)));
    add('reply time, slowest tenth', (m) => secs(percentile(pick(m).turnMs, 0.9)));
    return { labels, lines };
  };
  {
    const { labels, lines } = rowMeasures((m) => m.whole);
    labels.unshift(
      'quotes reached, of expected',
      'judge tone (mean, 1 to 5)',
      'chats short of the finish line',
    );
    lines.unshift(
      (m) => frac(m.quotesReached, m.quotesExpected),
      (m) => num(m.toneMean, 1),
      (m) => frac(m.misses, m.chats),
    );
    for (const g of ALWAYS_PASS_GROUPS) {
      labels.push(`always 100%: ${g.replace('must_pass.', '')}`);
      lines.push((m) => frac(m.alwaysPass[g]!.n, m.alwaysPass[g]!.of));
    }
    labels.push('pence per finished chat, from the desk-only spend');
    lines.push((m) => num(ratio(m.deskPence, m.finished), 1));
    out.push(...table('Whole chat', columns, lines, labels));
  }
  for (const s of BENCH_SKILLS) {
    if (!a.skills[s].turns && !c.skills[s].turns) continue;
    const { labels, lines } = rowMeasures((m) => m.skills[s]);
    out.push(...table(`Skill: ${s}`, columns, lines, labels));
  }
  return out;
}

/**
 * Every run of the changed side, each run's headlines and the spread between them, beside the spread of the
 * as-built runs given (the weekly runs). A reply-model change is read against that spread, not one run.
 */
export function spreadReport(
  changed: readonly (readonly PersonaResult[])[],
  asBuiltRuns: readonly (readonly PersonaResult[])[],
): string[] {
  const c = changed.map((r) => runHeadlines(measureRun(r)));
  const w = asBuiltRuns.map((r) => runHeadlines(measureRun(r)));
  const keys = Object.keys(c[0] ?? runHeadlines(measureRun([])));
  return [
    '### Runs and spread',
    '',
    `| measure | ${c.map((_, i) => `changed run ${i + 1}`).join(' | ')} | changed spread | as-built runs (${w.length}) | as-built spread |`,
    `| --- | ${c.map(() => '---').join(' | ')} | --- | --- | --- |`,
    ...keys.map(
      (k) =>
        `| ${k} | ${c.map((r) => num(r[k] ?? null)).join(' | ')} | ${num(spreadOf(c, k))} | ${w.map((r) => num(r[k] ?? null)).join(', ') || '-'} | ${num(spreadOf(w, k))} |`,
    ),
    '',
    w.length < 2
      ? "The as-built spread needs at least two weekly runs (pass them with `--weekly`); until then a change inside the changed side's own spread is not a result."
      : 'A difference smaller than both spreads is noise, not a result.',
    '',
  ];
}
