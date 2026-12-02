// ESLint's typed promise rules hold the whole project's type information in
// one process; two halves keep each under its heap limit. Both always run so
// one report shows every failure.
import { spawnSync } from 'node:child_process';

const halves = [['apps'], ['.', '--ignore-pattern', 'apps/**']];
let failed = false;
for (const targets of halves) {
  const result = spawnSync(
    process.execPath,
    ['--max-old-space-size=6144', 'node_modules/eslint/bin/eslint.js', ...targets, '--max-warnings', '0'],
    { stdio: 'inherit' },
  );
  if (result.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
