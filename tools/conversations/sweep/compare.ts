/**
 * `npx tsx tools/conversations/sweep/compare.ts <before> <after>`: two sweeps of the same customers
 * side by side, as the finish line reads them, with the measures the first sweep's report counted
 * (a quote promised and none sent, text-preference cards, hand-offs, turns answered only by a hold),
 * the picture coverage of each (./picture-coverage.ts) with the asks it took, and each customer's
 * misses and coverage before and after. Reads the `personas/` of each directory; no models.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pictureCoverage, styleOf, summariseCoverage } from './picture-coverage';
import { finishLineMisses, scoreboard } from './summary';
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
const [beforeDir, afterDir] = process.argv.slice(2);
const before = read(beforeDir!),
  after = read(afterDir!);
const b = scoreboard(before),
  a = scoreboard(after);
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '-');
console.log('| measure | bar | before | after |\n| --- | --- | --- | --- |');
b.rows.forEach((row, i) =>
  console.log(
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
console.log(`| quote promised, none sent | 0 | ${promised(before)} | ${promised(after)} |`);
console.log(
  `| conversations with a text-preference confirmation card | 0 | ${textPref(before)} | ${textPref(after)} |`,
);
console.log(`| conversations handing anything to Ben | | ${anyBen(before)} | ${anyBen(after)} |`);
console.log(
  `| a customer message answered only by a hold | | ${silentTurns(before)} | ${silentTurns(after)} |`,
);
const spend = (rs: PersonaResult[]) => (rs.reduce((s, r) => s + r.spentPence.total, 0) / 100).toFixed(2);
console.log(`| spend | | £${spend(before)} | £${spend(after)} |`);
const cb = summariseCoverage(before),
  ca = summariseCoverage(after);
const rate = (r: number | null) => (r === null ? '-' : `${Math.round(r * 1000) / 10}%`);
console.log(
  `| picture coverage (dimensions confirmed or supported) | | ${cb.covered}/${cb.of} (${rate(cb.rate)}) | ${ca.covered}/${ca.of} (${rate(ca.rate)}) |`,
);
console.log(
  `| customers with any picture signal | | ${cb.withAny}/${cb.measured} | ${ca.withAny}/${ca.measured} |`,
);
console.log(`| asks a customer (questions and requests) | | ${cb.meanAsks ?? '-'} | ${ca.meanAsks ?? '-'} |`);
console.log(
  `| customer turns a conversation | | ${cb.meanCustomerTurns ?? '-'} | ${ca.meanCustomerTurns ?? '-'} |`,
);
console.log(
  '\npicture coverage by dimension (customers covering it)\n| dimension | before | after |\n| --- | --- | --- |',
);
for (const d of Object.keys(cb.byDimension))
  console.log(`| ${d} | ${cb.byDimension[d]} | ${ca.byDimension[d] ?? 0} |`);
console.log('\npicture coverage by way of writing\n| customers | before | after |\n| --- | --- | --- |');
for (const style of [...new Set(after.map((r) => styleOf(r.persona.style)))].sort()) {
  const of = (rs: PersonaResult[]) => summariseCoverage(rs.filter((r) => styleOf(r.persona.style) === style));
  const [x, y] = [of(before), of(after)];
  console.log(
    `| ${style} | ${x.covered}/${x.of} (${rate(x.rate)}) | ${y.covered}/${y.of} (${rate(y.rate)}) |`,
  );
}
const covered = (r: PersonaResult | undefined) => {
  const c = r ? pictureCoverage(r) : null;
  return c
    ? `${c.covered}/${c.of}${c.covered ? ` ${c.dimensions.map((d) => `${d.dimension}=${d.values.join('+')}`).join(' ')}` : ''}; ${c.asks} asks`
    : 'not measured';
};
console.log('\nper customer (after): misses, then picture coverage');
for (const r of after.sort((x, y) => x.id.localeCompare(y.id))) {
  const m = finishLineMisses(r);
  const earlier = before.find((x) => x.id === r.id);
  const was = earlier ? finishLineMisses(earlier) : ['not played'];
  console.log(
    `${r.id}: ${r.outcome}${r.quoteSent ? ' (quote)' : ''} | after [${m.join(',')}] | before [${was.join(',')}] | picture after ${covered(r)} | before ${covered(earlier)}`,
  );
}
