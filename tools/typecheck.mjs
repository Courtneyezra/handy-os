// The projects are checked one after another, so only one holds its types in memory at a time.
import { spawnSync } from 'node:child_process';
import os from 'node:os';

const projects = [
  'tsconfig.json',
  'packages/ui/tsconfig.json',
  'apps/web/tsconfig.json',
  'tools/preview/tsconfig.json',
  'apps/website/src/landing/tsconfig.json',
  'apps/website/tsconfig.json',
  'tools/website-visits/tsconfig.json',
];
for (const project of projects) {
  const result = spawnSync(
    process.execPath,
    [
      '--max-old-space-size=4096',
      'node_modules/typescript/bin/tsc',
      '--noEmit',
      '-p',
      project,
      ...process.argv.slice(2),
    ],
    { stdio: 'inherit' },
  );
  if (result.signal) process.exit(128 + os.constants.signals[result.signal]);
  if (result.status !== 0) process.exit(result.status ?? 1);
}
