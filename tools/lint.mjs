// ESLint's typed promise rules hold the whole project's type information in
// one process; two halves keep each under its heap limit. A half that fails
// still lets the other run, so one report shows every failure. Named files
// are linted in one run.
import { spawnSync } from 'node:child_process';
import os from 'node:os';

const args = process.argv.slice(2);
const halves = args.some((arg) => !arg.startsWith('-'))
  ? [args]
  : [['apps'], ['.', '--ignore-pattern', 'apps/**']].map((half) => [...half, ...args]);
let failed = false;
for (const targets of halves) {
  const result = spawnSync(
    process.execPath,
    ['--max-old-space-size=6144', 'node_modules/eslint/bin/eslint.js', ...targets, '--max-warnings', '0'],
    { stdio: 'inherit' },
  );
  // A signal means something outside ended the half, usually for memory: starting the other adds to it.
  if (result.signal) {
    console.error(`lint: ended by ${result.signal}. Not starting anything else.`);
    process.exit(128 + os.constants.signals[result.signal]);
  }
  if (result.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
