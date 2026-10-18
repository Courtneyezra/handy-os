/**
 * Record a suite's pre-production floor from a run's report (EVALS.md section 5):
 *
 *   pnpm evals:baseline eval-results/nightly/router.report.json
 *
 * The report must be a live run (a label run proves nothing about an agent) with an agent bound.
 * The floors go into baselines.json, reviewed like code in the pull request that declares the
 * package done.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BASELINES_FILE, readBaselines, withFloors } from './baselines';
import type { SuiteReport } from './suite';

export function main(argv: string[], now: () => Date = () => new Date()): number {
  const file = argv[0];
  if (!file) {
    console.error('pnpm evals:baseline <suite report.json>');
    return 2;
  }
  const report = JSON.parse(
    fs.readFileSync(path.resolve(process.env.INIT_CWD ?? process.cwd(), file), 'utf8'),
  ) as SuiteReport;
  if (report.mode !== 'live') {
    console.error(`${file}: a ${report.mode} run records no floor; run the suite live first`);
    return 1;
  }
  if (report.unbound) {
    console.error(`${file}: no agent was bound (${report.unbound}); nothing to record`);
    return 1;
  }
  const next = withFloors(readBaselines(), report, now().toISOString().slice(0, 10));
  fs.writeFileSync(BASELINES_FILE, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`baselines.json: ${report.suite} floors recorded from ${file}`);
  return 0;
}

function invokedDirectly(): boolean {
  const entry = process.argv[1];
  return !!entry && (entry.endsWith('/baseline-cli.ts') || import.meta.url === pathToFileURL(entry).href);
}

if (invokedDirectly()) process.exitCode = main(process.argv.slice(2));
