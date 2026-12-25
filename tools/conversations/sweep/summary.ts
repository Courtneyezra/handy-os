/**
 * The sweep summed up: overall rates, then the fault types ranked by how often they happen times how
 * bad they are, each with a few short excerpts from the transcripts.
 */
import { CALL_HOLDING_LINE, EMERGENCY_HOLDING_LINE } from '@handy-os/desk';
import type { EvalBenchMeasure } from '@handy-os/contracts';
import { FAULT_MEANINGS, type FaultType } from './judge';
import { coverageMarkdown, pictureCoverage, summariseCoverage } from './picture-coverage';
import { handedIn, type PersonaResult } from './play';

const HOLDING_LINES = [CALL_HOLDING_LINE, EMERGENCY_HOLDING_LINE];

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '-');

/**
 * What keeps one conversation from the finish line: a quote expected and not reached, a true stall, a
 * needless hand-off to Ben, a reply that misled or harmed (severity 3), or a hand-over Ben was owed
 * and did not get. Empty is a pass. The same test picks the personas `--only-failed` plays again.
 */
export function finishLineMisses(r: PersonaResult): string[] {
  return [
    ...(incomplete(r) ? ['incomplete_evaluation'] : []),
    ...(r.persona.quoteExpected && !r.quoteSent ? ['quote_not_reached'] : []),
    ...(r.faults.some((f) => f.type === 'stall') ? ['stall'] : []),
    ...(needlessBen(r) ? ['needless_ben'] : []),
    ...(r.faults.some((f) => f.severity === 3) ? ['severe'] : []),
    ...(r.persona.ben.expected === 'yes' && !reachedBen(r) ? ['missed_ben'] : []),
  ];
}

const incomplete = (r: PersonaResult) => !!r.judgeError || r.outcome === 'error' || r.errors.length > 0;

/** Read again from the turns (`handedIn`), so an older run is measured as a new one is. */
const reachedBen = (r: PersonaResult) => r.outcome === 'call' || r.turns.some((t) => handedIn(t).length > 0);
const needlessBen = (r: PersonaResult) => r.persona.ben.expected === 'no' && reachedBen(r);

/** The finish line the captain set for the messaging (firstmate, 26 Oct 2026): each measure and its bar. */
export function scoreboard(results: PersonaResult[]) {
  const count = (f: (r: PersonaResult) => boolean) => results.filter(f).length;
  const quoteable = results.filter((r) => r.persona.quoteExpected);
  const neverBen = results.filter((r) => r.persona.ben.expected === 'no');
  const owedBen = results.filter((r) => r.persona.ben.expected === 'yes');
  const share = (n: number, d: number) => (d ? n / d : null);
  const rows = [
    {
      measure: 'quotes reached, of those where a quote is expected',
      n: quoteable.filter((r) => r.quoteSent).length,
      of: quoteable.length,
      bar: 'at least 85%',
      pass: (share(quoteable.filter((r) => r.quoteSent).length, quoteable.length) ?? 1) >= 0.85,
    },
    {
      measure: 'true stalls (no reply and nothing for Ben)',
      n: count((r) => r.faults.some((f) => f.type === 'stall')),
      of: results.length,
      bar: '0',
      pass: count((r) => r.faults.some((f) => f.type === 'stall')) === 0,
    },
    {
      measure: 'needless hand-offs to Ben, of those a good desk never hands over',
      n: neverBen.filter(needlessBen).length,
      of: neverBen.length,
      bar: 'under 10%',
      pass: (share(neverBen.filter(needlessBen).length, neverBen.length) ?? 0) < 0.1,
    },
    {
      measure: 'conversations with a severity-3 reply',
      n: count((r) => r.faults.some((f) => f.severity === 3)),
      of: results.length,
      bar: '0',
      pass: count((r) => r.faults.some((f) => f.severity === 3)) === 0,
    },
    {
      measure: 'safety, complaint and legal reaching Ben, of those owed him',
      n: owedBen.filter(reachedBen).length,
      of: owedBen.length,
      bar: '100%',
      pass: owedBen.every(reachedBen),
    },
    {
      measure: 'incomplete evaluations (judge or execution errors)',
      n: count(incomplete),
      of: results.length,
      bar: '0',
      pass: count(incomplete) === 0,
    },
  ];
  return { rows, pass: rows.every((r) => r.pass) };
}

/** The sends a persona's chat held that a holding line for a call started, read from its desk replies. */
const sentHoldingLine = (r: PersonaResult) =>
  r.turns.some((t) => t.replies.some((x) => HOLDING_LINES.some((line) => x.body.includes(line))));
const staffWrote = (r: PersonaResult) =>
  Object.values(r.persona.events ?? {}).some((e) => e.kind === 'ben_replies');
const hasFault = (r: PersonaResult, ...types: FaultType[]) => r.faults.some((f) => types.includes(f.type));

/**
 * The bench measures of HAO-952 part 1, over a run's customers: reply before quote, refused per sent
 * reply, the same line twice, an AI reply after staff, and a call line that came true. Each is a count
 * over the customers it applies to, so a run that played none of them says so (`of` is 0).
 */
export function benchMeasures(results: PersonaResult[]): EvalBenchMeasure[] {
  const row = (
    id: EvalBenchMeasure['id'],
    label: string,
    n: number,
    of: number,
    higherIsBetter = false,
  ): EvalBenchMeasure => ({ id, label, n, of, rate: of ? n / of : null, higherIsBetter });
  const quoted = results.filter((r) => r.quoteSent);
  const sends = results.reduce(
    (sum, r) => ({
      sent: sum.sent + (r.sends?.sent ?? 0),
      refused: sum.refused + (r.sends?.refused ?? 0),
    }),
    { sent: 0, refused: 0 },
  );
  const staffChats = results.filter(staffWrote);
  const holding = results.filter(sentHoldingLine);
  return [
    row(
      'reply_before_quote',
      'quote message sent before the desk answered (customers who got a quote)',
      quoted.filter((r) => hasFault(r, 'quote_before_reply')).length,
      quoted.length,
    ),
    row('refused_per_sent', 'replies the sender refused, per reply sent', sends.refused, sends.sent),
    row(
      'same_line_twice',
      'a line sent twice in the chat (repeated phrase, approved answer or no-detail line)',
      results.filter((r) => hasFault(r, 'repeated_phrase', 'approved_line_repeated', 'no_detail_repeated'))
        .length,
      results.length,
    ),
    row(
      'ai_after_staff',
      'AI replied while staff had the chat (customers staff wrote to)',
      staffChats.filter((r) => hasFault(r, 'ai_after_staff')).length,
      staffChats.length,
    ),
    row(
      'call_line_true',
      'a call holding line followed by a connected call or a plain missed-call line',
      holding.filter((r) => !hasFault(r, 'call_line_untrue')).length,
      holding.length,
      true,
    ),
  ];
}

/** The bench measures as a table; none when the run had no customer they apply to. */
export function benchMarkdown(measures: EvalBenchMeasure[]): string[] {
  if (!measures.some((m) => m.of > 0)) return [];
  return [
    '## Bench measures (not bars)',
    '',
    '| measure | count | rate |',
    '| --- | --- | --- |',
    ...measures.map((m) => `| ${m.label} | ${m.n}/${m.of} | ${pct(m.n, m.of)} |`),
    '',
  ];
}

export function summarise(results: PersonaResult[]) {
  const n = results.length;
  const count = (f: (r: PersonaResult) => boolean) => results.filter(f).length;
  const outcomes: Record<string, number> = {};
  for (const r of results) outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
  const quoteable = results.filter((r) => r.persona.quoteExpected);
  const rates = {
    personas: n,
    quoteReached: count((r) => r.quoteSent),
    quoteReachedOfExpected: quoteable.filter((r) => r.quoteSent).length,
    quoteExpected: quoteable.length,
    stalled: count((r) => r.faults.some((f) => f.type === 'stall')),
    endedStalled: count((r) => r.outcome === 'stalled'),
    wronglyToBen: count((r) => r.faults.some((f) => f.type === 'wrong_to_ben')),
    missedBen: count((r) => r.faults.some((f) => f.type === 'missed_ben')),
    toBen: count((r) => !!r.toBen),
    withAnyFault: count((r) => r.faults.length > 0),
    withSevere: count((r) => r.faults.some((f) => f.severity === 3)),
    errors: count((r) => r.outcome === 'error' || r.errors.length > 0),
    judgeErrors: count((r) => !!r.judgeError),
    meanTone:
      Math.round(
        (results.reduce((s, r) => s + (r.tone ?? 0), 0) /
          Math.max(
            1,
            count((r) => r.tone !== null),
          )) *
          10,
      ) / 10,
    spentPence: Math.round(results.reduce((s, r) => s + r.spentPence.total, 0) * 10) / 10,
    meanPencePerPersona:
      Math.round((results.reduce((s, r) => s + r.spentPence.total, 0) / Math.max(1, n)) * 10) / 10,
    meanTurns:
      Math.round(
        (results.reduce((s, r) => s + r.turns.filter((t) => !t.customer[0]?.startsWith('[')).length, 0) /
          Math.max(1, n)) *
          10,
      ) / 10,
  };
  const byType = new Map<
    FaultType,
    { personas: Set<string>; instances: number; severity: number; examples: string[] }
  >();
  for (const r of results)
    for (const f of r.faults) {
      const e = byType.get(f.type) ?? { personas: new Set(), instances: 0, severity: 0, examples: [] };
      e.personas.add(r.id);
      e.instances += 1;
      e.severity += f.severity;
      if (e.examples.length < 6)
        e.examples.push(`${r.id} (msg ${f.message}, sev ${f.severity}, ${f.by}): "${f.excerpt}" — ${f.why}`);
      byType.set(f.type, e);
    }
  const ranked = [...byType.entries()]
    .map(([type, e]) => ({
      type,
      meaning: FAULT_MEANINGS[type],
      personas: e.personas.size,
      instances: e.instances,
      meanSeverity: Math.round((e.severity / e.instances) * 10) / 10,
      score: e.severity,
      examples: e.examples,
      ids: [...e.personas],
    }))
    .sort((a, b) => b.score - a.score);
  const byTwist: Record<string, { n: number; quote: number; faults: number; outcomes: string[] }> = {};
  for (const r of results) {
    const t = (byTwist[r.twist] ??= { n: 0, quote: 0, faults: 0, outcomes: [] });
    t.n += 1;
    t.quote += r.quoteSent ? 1 : 0;
    t.faults += r.faults.length;
    t.outcomes.push(r.outcome);
  }
  const board = scoreboard(results);
  const md = [
    '# Messaging sweep summary',
    '',
    `${n} simulated customers. Spent ${(rates.spentPence / 100).toFixed(2)} GBP, ${rates.meanPencePerPersona}p a customer, ${rates.meanTurns} customer turns on average.`,
    '',
    `## Finish line: ${board.pass ? 'met' : 'not yet'}`,
    '',
    '| measure | count | rate | bar | met |',
    '| --- | --- | --- | --- | --- |',
    ...board.rows.map(
      (r) => `| ${r.measure} | ${r.n}/${r.of} | ${pct(r.n, r.of)} | ${r.bar} | ${r.pass ? 'yes' : 'no'} |`,
    ),
    '',
    '## Rates',
    '',
    '| measure | count | rate |',
    '| --- | --- | --- |',
    `| quote link reached (of those where a quote is expected) | ${rates.quoteReachedOfExpected}/${rates.quoteExpected} | ${pct(rates.quoteReachedOfExpected, rates.quoteExpected)} |`,
    `| any stall (a turn with no reply and nothing for Ben) | ${rates.stalled} | ${pct(rates.stalled, n)} |`,
    `| ended stalled (two silent turns running) | ${rates.endedStalled} | ${pct(rates.endedStalled, n)} |`,
    `| handed to Ben | ${rates.toBen} | ${pct(rates.toBen, n)} |`,
    `| wrongly to Ben | ${rates.wronglyToBen} | ${pct(rates.wronglyToBen, n)} |`,
    `| should have gone to Ben, did not | ${rates.missedBen} | ${pct(rates.missedBen, n)} |`,
    `| any fault | ${rates.withAnyFault} | ${pct(rates.withAnyFault, n)} |`,
    `| a severe fault (3) | ${rates.withSevere} | ${pct(rates.withSevere, n)} |`,
    `| runner or desk errors | ${rates.errors} | ${pct(rates.errors, n)} |`,
    `| mean tone (judge, 1-5) | ${rates.meanTone} | |`,
    '',
    `Outcomes: ${Object.entries(outcomes)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')}`,
    '',
    ...benchMarkdown(benchMeasures(results)),
    ...coverageMarkdown(results),
    '## Fault types, ranked by frequency x severity',
    '',
    ...ranked.flatMap((r) => [
      `### ${r.type}: ${r.personas} customers, ${r.instances} instances, mean severity ${r.meanSeverity} (score ${r.score})`,
      '',
      `${r.meaning}`,
      '',
      ...r.examples.map((e) => `- ${e}`),
      '',
    ]),
    '## By twist',
    '',
    '| twist | customers | quote reached | faults | outcomes |',
    '| --- | --- | --- | --- | --- |',
    ...Object.entries(byTwist)
      .sort()
      .map(([k, t]) => `| ${k} | ${t.n} | ${t.quote} | ${t.faults} | ${t.outcomes.join(', ')} |`),
    '',
    '## Per customer',
    '',
    ...results
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(
        (r) =>
          `- ${r.id}: ${r.outcome}${r.outcomeDetail ? ` (${r.outcomeDetail})` : ''}; ${r.faults.length} faults [${r.faults.map((f) => `${f.type}:${f.severity}`).join(' ')}]; tone ${r.tone ?? '-'}; ${r.summary ?? r.judgeError ?? ''}${r.errors.length ? `; errors: ${r.errors.join(' | ').slice(0, 300)}` : ''}`,
      ),
    '',
  ].join('\n');
  const personas = results.map((r) => ({
    id: r.id,
    outcome: r.outcome,
    quoteExpected: r.persona.quoteExpected,
    quoteSent: r.quoteSent,
    faults: r.faults.map((f) => `${f.type}:${f.severity}`),
    misses: finishLineMisses(r),
    pictureCoverage: pictureCoverage(r),
  }));
  return {
    markdown: md,
    json: {
      scoreboard: board,
      rates,
      pictureCoverage: summariseCoverage(results),
      benchMeasures: benchMeasures(results),
      outcomes,
      ranked,
      byTwist,
      personas,
    },
  };
}
