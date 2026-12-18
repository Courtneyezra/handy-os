/**
 * `npx tsx tools/conversations/sweep/compare.ts <before> <after>`: two sweeps of the same customers
 * side by side, as the finish line reads them, with the measures the first sweep's report counted
 * (a quote promised and none sent, text-preference cards, hand-offs, turns answered only by a hold),
 * the picture coverage of each (./picture-coverage.ts) with the asks it took, and each customer's
 * misses and coverage before and after. Reads the `personas/` of each directory; no models.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pictureCoverage, styleOf, summariseCoverage } from './picture-coverage';
import { finishLineMisses, scoreboard } from './summary';
import { skillComparison, spreadReport } from './trial-measures';
import { PERSONAS } from './personas';
import { handedIn, type PersonaResult } from './play';
const read = (dir: string): PersonaResult[] =>
  readdirSync(join(dir, 'personas'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(dir, 'personas', f), 'utf8')) as PersonaResult)
    .map((result) => {
      const current = PERSONAS.find((p) => p.id === result.id);
      const persona = current
        ? { ...result.persona, ben: current.ben, quoteExpected: current.quoteExpected }
        : result.persona;
      return {
        ...result,
        persona,
        faults: result.faults.filter(
          (fault) =>
            !(fault.type === 'missed_ben' && persona.ben.expected !== 'yes') &&
            !(fault.type === 'wrong_to_ben' && persona.ben.expected !== 'no') &&
            !(fault.type === 'quote_not_reached' && !persona.quoteExpected),
        ),
      };
    });
// Positional: the two directories. Flags: `--also a,b` more runs of the after side (a reply-model trial plays
// three), `--weekly a,b` the weekly as-built runs whose spread they are read against, `--trial NAME=model`
// what changed, `--write file` to keep the report.
const positional: string[] = [];
const flag: Record<string, string> = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i]!;
  if (a.startsWith('--')) flag[a] = process.argv[++i] ?? '';
  else positional.push(a);
}
const [beforeDir, afterDir] = positional;
const written: string[] = [];
const log = (line = '') => {
  written.push(line);
  console.log(line);
};
const before = read(beforeDir!),
  after = read(afterDir!);
const dirs = (v: string | undefined) => (v ? v.split(',').filter(Boolean) : []);
const afterRuns = [after, ...dirs(flag['--also']).map(read)];
const weeklyRuns = dirs(flag['--weekly']).map(read);
const b = scoreboard(before),
  a = scoreboard(after);
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '-');
log('| measure | bar | before | after |\n| --- | --- | --- | --- |');
b.rows.forEach((row, i) =>
  log(
    `| ${row.measure} | ${row.bar} | ${row.n}/${row.of} (${pct(row.n, row.of)}) | ${a.rows[i]!.n}/${a.rows[i]!.of} (${pct(a.rows[i]!.n, a.rows[i]!.of)}) |`,
  ),
);
const promised = (rs: PersonaResult[]) =>
  rs.filter(
    (r) => !r.quoteSent && r.transcript.some((l) => /desk:.*(send the quote over|get it priced up)/i.test(l)),
  ).length;
const textPref = (rs: PersonaResult[]) =>
  rs.filter((r) =>
    r.turns.some((t) => (t.heldDetail ?? []).some((d) => d.includes('communication_preference:'))),
  ).length;
const anyBen = (rs: PersonaResult[]) => rs.filter((r) => r.turns.some((t) => handedIn(t).length)).length;
const silentTurns = (rs: PersonaResult[]) =>
  rs.filter((r) =>
    r.turns.some((t) => !t.customer[0]?.startsWith('[') && !t.replies.length && handedIn(t).length),
  ).length;
log(`| quote promised, none sent | 0 | ${promised(before)} | ${promised(after)} |`);
log(
  `| conversations with a text-preference confirmation card | 0 | ${textPref(before)} | ${textPref(after)} |`,
);
log(`| conversations handing anything to Ben | | ${anyBen(before)} | ${anyBen(after)} |`);
log(`| a customer message answered only by a hold | | ${silentTurns(before)} | ${silentTurns(after)} |`);
const spend = (rs: PersonaResult[]) => (rs.reduce((s, r) => s + r.spentPence.total, 0) / 100).toFixed(2);
log(`| spend | | £${spend(before)} | £${spend(after)} |`);
const cb = summariseCoverage(before),
  ca = summariseCoverage(after);
const rate = (r: number | null) => (r === null ? '-' : `${Math.round(r * 1000) / 10}%`);
log(
  `| picture coverage (dimensions confirmed or supported) | | ${cb.covered}/${cb.of} (${rate(cb.rate)}) | ${ca.covered}/${ca.of} (${rate(ca.rate)}) |`,
);
log(`| customers with any picture signal | | ${cb.withAny}/${cb.measured} | ${ca.withAny}/${ca.measured} |`);
log(`| asks a customer (questions and requests) | | ${cb.meanAsks ?? '-'} | ${ca.meanAsks ?? '-'} |`);
log(`| customer turns a conversation | | ${cb.meanCustomerTurns ?? '-'} | ${ca.meanCustomerTurns ?? '-'} |`);
log(
  '\npicture coverage by dimension (customers covering it)\n| dimension | before | after |\n| --- | --- | --- |',
);
for (const d of Object.keys(cb.byDimension))
  log(`| ${d} | ${cb.byDimension[d]} | ${ca.byDimension[d] ?? 0} |`);
log('\npicture coverage by way of writing\n| customers | before | after |\n| --- | --- | --- |');
for (const style of [...new Set(after.map((r) => styleOf(r.persona.style)))].sort()) {
  const of = (rs: PersonaResult[]) => summariseCoverage(rs.filter((r) => styleOf(r.persona.style) === style));
  const [x, y] = [of(before), of(after)];
  log(`| ${style} | ${x.covered}/${x.of} (${rate(x.rate)}) | ${y.covered}/${y.of} (${rate(y.rate)}) |`);
}
const covered = (r: PersonaResult | undefined) => {
  const c = r ? pictureCoverage(r) : null;
  return c
    ? `${c.covered}/${c.of}${c.covered ? ` ${c.dimensions.map((d) => `${d.dimension}=${d.values.join('+')}`).join(' ')}` : ''}; ${c.asks} asks`
    : 'not measured';
};
log('\nper customer (after): misses, then picture coverage');
for (const r of after.sort((x, y) => x.id.localeCompare(y.id))) {
  const m = finishLineMisses(r);
  const earlier = before.find((x) => x.id === r.id);
  const was = earlier ? finishLineMisses(earlier) : ['not played'];
  log(
    `${r.id}: ${r.outcome}${r.quoteSent ? ' (quote)' : ''} | after [${m.join(',')}] | before [${was.join(',')}] | picture after ${covered(r)} | before ${covered(earlier)}`,
  );
}

log(`\n## ${flag['--trial'] ? `Model trial: ${flag['--trial']}` : 'Per skill'}\n`);
log(
  `The after side is ${afterRuns.length} run${afterRuns.length === 1 ? '' : 's'}${afterRuns.length > 1 ? ', pooled in the tables' : ''}; the before side is the as-built agent on the same customers.\n`,
);
for (const line of skillComparison(before, afterRuns.flat())) log(line);
if (afterRuns.length > 1 || weeklyRuns.length)
  for (const line of spreadReport(afterRuns, [before, ...weeklyRuns])) log(line);
if (flag['--write']) writeFileSync(flag['--write'], written.join('\n') + '\n');
