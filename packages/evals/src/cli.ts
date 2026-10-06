/**
 * The spec, checked and listed. Plays nothing and spends nothing.
 *
 *   pnpm evals:list                                   every journey with its stages and checkpoints
 *   pnpm evals:list -- --rulings-source <file>        also compare docs/rulings.md with the live record
 *
 * Exit 1 when a journey file is invalid, a journey cites an answer the rulings record does not hold,
 * the record disagrees with itself, or it is behind the live record it was compared with.
 */
import { checkpointsOf, loadJourneys } from './journey-schema';
import { readRulings, rulingsProblems, staleness } from './rulings';

function main(argv: string[]): number {
  const sourceAt = argv.indexOf('--rulings-source');
  const source = sourceAt >= 0 ? argv[sourceAt + 1] : undefined;
  if (sourceAt >= 0 && !source) {
    console.error('--rulings-source needs the path of the live record');
    return 2;
  }

  const problems: string[] = [];
  const rulings = readRulings();
  problems.push(...rulingsProblems(rulings).map((p) => `docs/rulings.md: ${p}`));
  const held = new Set(rulings.answers);

  const { journeys, problems: invalid } = loadJourneys();
  problems.push(...invalid);
  for (const journey of journeys) {
    const checkpoints = checkpointsOf(journey);
    const cited = new Set(checkpoints.flatMap((c) => c.checkpoint.rulings ?? []));
    console.log(
      `${journey.id}  (${journey.kind}, ${journey.stages.length} stages, ${checkpoints.length} checkpoints, ${cited.size} rulings cited)`,
    );
    for (const stage of journey.stages) console.log(`    ${stage.id}: ${stage.title}`);
    for (const n of cited)
      if (!held.has(n))
        problems.push(`${journey.id}: cites answer ${n}, which docs/rulings.md does not hold`);
  }
  const stated = rulings.stated;
  console.log(
    `\n${journeys.length} journeys; rulings record: ${stated ? `${stated.count} answers as at ${stated.asAt}` : 'size not stated'}`,
  );

  if (source) {
    const stale = staleness(rulings, readRulings(source));
    if (stale) problems.push(stale);
    else console.log('rulings record: matches the live record');
  }
  for (const p of problems) console.error(`PROBLEM: ${p}`);
  return problems.length ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
