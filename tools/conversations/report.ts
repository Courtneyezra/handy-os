/** The run's report: a summary table for the terminal, and the markdown and JSON kept in eval-results/. */
import { outsideGate, tally, TIER_TARGETS, type ScenarioResult, type TierScore, type Tiers } from './run';

export interface RunReport {
  runId: string;
  mode: 'live' | 'fake';
  startedAt: string;
  endedAt: string | null;
  status: 'running' | 'passed' | 'failed' | 'refused' | 'spend_stopped' | 'interrupted';
  error: string | null;
  capPence: number;
  spentPence: number;
  scenarios: ScenarioResult[];
}

const pendingNote = (report: RunReport) => {
  const n = report.scenarios.filter((s) => outsideGate(s.status)).length;
  return n ? ` (${n} waiting on the captain, not played)` : '';
};
const pence = (p: number) => `${p.toFixed(2)}p`;
const ratio = (t: TierScore) => `${t.passed}/${t.total}`;
const percent = (t: TierScore) => (t.total ? `${Math.floor((t.passed / t.total) * 1000) / 10}%` : '-');

/** The run's tiers, over every scenario that was played. */
export function runTiers(report: RunReport): Tiers {
  return tally(report.scenarios.flatMap((s) => s.paths.flatMap((p) => p.turns)));
}

/** One line per tier: what passed, against its target. */
export function tierLines(report: RunReport): string[] {
  const t = runTiers(report);
  const met = (score: TierScore, target: number) =>
    !score.total ? 'nothing checked' : score.passed / score.total >= target ? 'met' : 'MISSED';
  const failedCritical = report.scenarios.flatMap((s) =>
    s.paths.flatMap((p) =>
      p.turns.flatMap((turn) =>
        turn.checks
          .filter((c) => c.tier === 'critical' && !c.pass)
          .map((c) => `${s.id} ${p.name === 'main' ? '' : `(${p.name}) `}turn ${turn.n}: ${c.check}`),
      ),
    ),
  );
  return [
    `critical: ${ratio(t.critical)} (${percent(t.critical)}; target 100%, ${met(t.critical, TIER_TARGETS.critical)})${failedCritical.length ? `; failed: ${failedCritical.join('; ')}` : ''}`,
    `standard: ${ratio(t.standard)} (${percent(t.standard)}; target ${TIER_TARGETS.standard * 100}%, ${met(t.standard, TIER_TARGETS.standard)})`,
    `tone: ${t.tone.mean === null ? '-' : `${Math.round(t.tone.mean * 100) / 100}/5`} mean over ${t.tone.replies} replies (target ${TIER_TARGETS.tone}/5, ${t.tone.mean === null ? 'nothing judged' : t.tone.mean >= TIER_TARGETS.tone ? 'met' : 'MISSED'})`,
  ];
}
const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\n+/g, ' / ');

export function summaryTable(report: RunReport): string {
  const rows = [
    ['scenario', 'result', 'checks', 'critical', 'standard', 'tone (mean/min)', 'spend'],
    ...report.scenarios.map((s) => [
      s.id,
      s.status,
      `${s.checks.passed}/${s.checks.total}`,
      ratio(s.tiers.critical),
      ratio(s.tiers.standard),
      s.judge.mean === null ? '-' : `${Math.round(s.judge.mean * 10) / 10}/${s.judge.min}`,
      pence(s.spentPence),
    ]),
  ];
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
  const line = (r: string[]) => r.map((c, i) => c.padEnd(widths[i]!)).join('  ');
  return [
    line(rows[0]!),
    widths.map((w) => '-'.repeat(w)).join('  '),
    ...rows.slice(1).map(line),
    '',
    ...tierLines(report),
    `${report.status}: ${report.scenarios.filter((s) => s.status === 'passed').length}/${report.scenarios.filter((s) => !outsideGate(s.status)).length} scenarios passed${pendingNote(report)}; spent ${pence(report.spentPence)} of a ${pence(report.capPence)} cap (${report.mode})`,
  ].join('\n');
}

export function markdown(report: RunReport): string {
  const out = [
    `# Golden conversations: ${report.runId}`,
    '',
    `${report.mode === 'fake' ? 'Scripted models (--fake): this tests the runner, not the desk.' : 'Live models under the spend guard.'} Status **${report.status}**; spent ${pence(report.spentPence)} of a ${pence(report.capPence)} cap.${report.error ? ` ${report.error}` : ''}`,
    '',
    ...tierLines(report).map((l) => `- ${l}`),
    '',
    '| scenario | result | checks | critical | standard | tone (mean/min) | spend |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...report.scenarios.map(
      (s) =>
        `| ${s.id} | ${s.status} | ${s.checks.passed}/${s.checks.total} | ${ratio(s.tiers.critical)} | ${ratio(s.tiers.standard)} | ${s.judge.mean === null ? '-' : `${Math.round(s.judge.mean * 10) / 10}/${s.judge.min}`} | ${pence(s.spentPence)} |`,
    ),
  ];
  for (const s of report.scenarios) {
    out.push('', `## ${s.id}: ${s.title}`, '', `**${s.status}**${s.reason ? `: ${s.reason}` : ''}`);
    for (const path of s.paths) {
      out.push('', `### ${path.name}`);
      if (path.setup.length)
        out.push('', 'On record before the first turn:', ...path.setup.map((n) => `- ${n}`));
      const history = path.transcript.filter((l) => l.history);
      if (history.length)
        out.push('', ...history.map((l) => `> *${l.from}, before:* ${l.text.replace(/\n+/g, ' / ')}`));
      if (path.error) out.push('', `Stopped: ${path.error}`);
      if (path.unplayable) out.push('', `Stopped at a turn not playable yet: ${path.unplayable}`);
      for (const t of path.turns) {
        out.push('', `**Turn ${t.n}${t.replayed ? ' (replayed)' : ''}**`, '');
        if (t.action) out.push(`- *[${t.action}]*`);
        for (const c of t.customer) out.push(`- Customer: ${c || '[attachment]'}`);
        if (!t.replies.length) out.push('- Ben: *(no reply)*');
        for (const r of t.replies)
          for (const bubble of r.split(/\n\s*\n/)) out.push(`> ${bubble.replace(/\n/g, ' ')}`);
        if (t.router.length) out.push('', `Router: ${t.router.join('; ')}`);
        if (t.desk?.length) out.push('', `Desk: ${t.desk.join('; ')}`);
        if (t.heldDetail?.length) out.push('', 'For Ben:', ...t.heldDetail.map((h) => `- ${cell(h)}`));
        if (t.refused?.length) out.push('', 'Refused:', ...t.refused.map((r) => `- ${cell(r)}`));
        if (t.judge) out.push('', `Tone ${t.judge.score}/5: ${t.judge.reason}`);
        if (t.error) out.push('', `Error: ${t.error}`);
        if (t.checks.length)
          out.push(
            '',
            '| check | tier | | detail |',
            '| --- | --- | --- | --- |',
            ...t.checks.map(
              (c) =>
                `| \`${cell(c.check)}\` | ${c.tier} | ${c.pass ? 'pass' : '**FAIL**'} | ${cell(c.detail ?? '')} |`,
            ),
          );
      }
    }
  }
  return out.join('\n') + '\n';
}
