/**
 * The sweep summed up: overall rates, then the fault types ranked by how often they happen times how
 * bad they are, each with a few short excerpts from the transcripts.
 */
import { FAULT_TYPES, type FaultType } from './judge';
import type { PersonaResult } from './play';

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '-');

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
      meaning: FAULT_TYPES[type],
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
  const md = [
    '# Messaging sweep summary',
    '',
    `${n} simulated customers. Spent ${(rates.spentPence / 100).toFixed(2)} GBP, ${rates.meanPencePerPersona}p a customer, ${rates.meanTurns} customer turns on average.`,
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
  return { markdown: md, json: { rates, outcomes, ranked, byTwist } };
}
