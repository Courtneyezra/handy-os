/** The run's report: a summary table for the terminal, and the markdown and JSON kept in eval-results/. */
import { outsideGate, type ScenarioResult } from './run';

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
const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\n+/g, ' / ');

export function summaryTable(report: RunReport): string {
  const rows = [
    ['scenario', 'result', 'checks', 'tone (mean/min)', 'spend'],
    ...report.scenarios.map((s) => [
      s.id,
      s.status,
      `${s.checks.passed}/${s.checks.total}`,
      s.judge.mean === null ? '-' : `${s.judge.mean}/${s.judge.min}`,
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
    `${report.status}: ${report.scenarios.filter((s) => s.status === 'passed').length}/${report.scenarios.filter((s) => !outsideGate(s.status)).length} scenarios passed${pendingNote(report)}; spent ${pence(report.spentPence)} of a ${pence(report.capPence)} cap (${report.mode})`,
  ].join('\n');
}

export function markdown(report: RunReport): string {
  const out = [
    `# Golden conversations: ${report.runId}`,
    '',
    `${report.mode === 'fake' ? 'Scripted models (--fake): this tests the runner, not the desk.' : 'Live models under the spend guard.'} Status **${report.status}**; spent ${pence(report.spentPence)} of a ${pence(report.capPence)} cap.${report.error ? ` ${report.error}` : ''}`,
    '',
    '| scenario | result | checks | tone (mean/min) | spend |',
    '| --- | --- | --- | --- | --- |',
    ...report.scenarios.map(
      (s) =>
        `| ${s.id} | ${s.status} | ${s.checks.passed}/${s.checks.total} | ${s.judge.mean === null ? '-' : `${s.judge.mean}/${s.judge.min}`} | ${pence(s.spentPence)} |`,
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
        if (t.judge) out.push('', `Tone ${t.judge.score}/5: ${t.judge.reason}`);
        if (t.error) out.push('', `Error: ${t.error}`);
        if (t.checks.length)
          out.push(
            '',
            '| check | | detail |',
            '| --- | --- | --- |',
            ...t.checks.map(
              (c) => `| \`${cell(c.check)}\` | ${c.pass ? 'pass' : '**FAIL**'} | ${cell(c.detail ?? '')} |`,
            ),
          );
      }
    }
  }
  return out.join('\n') + '\n';
}
