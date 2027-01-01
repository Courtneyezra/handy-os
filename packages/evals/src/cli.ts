/**
 * The spec, checked and listed. Plays nothing and spends nothing.
 *
 *   pnpm evals:list                                   every journey, V1 journey and quote fixture
 *   pnpm evals:list -- --rulings-source <file>        also compare docs/rulings.md with the live record
 *
 * Exit 1 when a journey or quote fixture is invalid, a journey cites an answer the rulings record does not hold, code, tests or a journey cites an answer the rulebook marks overtaken,
 * the record disagrees with itself, or it is behind the live record it was compared with.
 */
import { pathToFileURL } from 'node:url';
import { productionHostRefusal } from '@handy-os/contracts';
import { loadFixtures } from './fixtures';
import { checkpointsOf, loadJourneys, loadV1Journeys, type Journey } from './journey-schema';
import { checkOvertakenCitations } from './overtaken';
import { readRulings, rulingsProblems, staleness } from './rulings';

export function main(argv: string[]): number {
  const refusal = productionHostRefusal('pnpm evals:list', process.env);
  if (refusal) {
    console.error(refusal);
    return 1;
  }
  const sourceAt = argv.indexOf('--rulings-source');
  const source = sourceAt >= 0 ? argv[sourceAt + 1] : undefined;
  if (sourceAt >= 0 && !source) {
    console.error('--rulings-source needs the path of the live record');
    return 2;
  }

  const problems: string[] = [];
  const rulings = readRulings();
  problems.push(...rulingsProblems(rulings).map((p) => `docs/rulings.md: ${p}`));
  problems.push(...checkOvertakenCitations());
  const held = new Set(rulings.answers);

  const cite = (journey: Journey, where: string): void => {
    for (const n of new Set(checkpointsOf(journey).flatMap((c) => c.checkpoint.rulings ?? [])))
      if (!held.has(n)) problems.push(`${where}: cites answer ${n}, which docs/rulings.md does not hold`);
  };

  const { journeys, problems: invalid } = loadJourneys();
  problems.push(...invalid);
  for (const journey of journeys) {
    const checkpoints = checkpointsOf(journey);
    const cited = new Set(checkpoints.flatMap((c) => c.checkpoint.rulings ?? []));
    console.log(
      `${journey.id}  (${journey.kind}, ${journey.stages.length} stages, ${checkpoints.length} checkpoints, ${cited.size} rulings cited)${journey.pending ? `  pending: ${journey.pending}` : ''}`,
    );
    for (const stage of journey.stages) console.log(`    ${stage.id}: ${stage.title}`);
    cite(journey, journey.id);
  }
  const stated = rulings.stated;
  console.log(
    `\n${journeys.length} journeys; rulings record: ${stated ? `${stated.count} answers as at ${stated.asAt}` : 'size not stated'}`,
  );

  const v1 = loadV1Journeys();
  problems.push(...v1.problems);
  for (const journey of v1.journeys) {
    console.log(journey.pending ? `v1 ${journey.id}  pending: ${journey.pending}` : `v1 ${journey.id}  play`);
    cite(journey, `v1 ${journey.id}`);
  }
  console.log(
    `${v1.journeys.length} v1 journeys; ${v1.journeys.filter((journey) => !journey.pending).length} ready to play`,
  );

  const quote = loadFixtures('quote');
  problems.push(...quote.problems);
  for (const fixture of quote.fixtures)
    console.log(`quote fixture ${fixture.id}  (${fixture.suite}, ${fixture.category})`);
  console.log(`${quote.fixtures.length} quote fixtures`);

  if (source) {
    const stale = staleness(rulings, readRulings(source));
    if (stale) problems.push(stale);
    else console.log('rulings record: matches the live record');
  }
  for (const p of problems) console.error(`PROBLEM: ${p}`);
  return problems.length ? 1 : 0;
}

function invokedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return (
    entry.endsWith('/cli.ts') || entry.endsWith('/cli.js') || import.meta.url === pathToFileURL(entry).href
  );
}

if (invokedDirectly()) process.exitCode = main(process.argv.slice(2));
