import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { RUN } from '../deploy/railway/services';

/** Railway runs a Dockerfile service's command in exec form: words split on spaces, quotes respected, no shell. */
function execWords(command: string): string[] {
  const words: string[] = [];
  let word = '';
  let quote: string | null = null;
  let started = false;
  for (const char of command) {
    if (quote) {
      if (char === quote) quote = null;
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (char === ' ') {
      if (started) words.push(word);
      word = '';
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (started) words.push(word);
  return words;
}

let bin: string;
let log: string;
beforeEach(async () => {
  bin = await mkdtemp(join(tmpdir(), 'handy-predeploy-'));
  log = join(bin, 'ran.log');
  await writeFile(
    join(bin, 'node'),
    `#!/bin/sh\necho "$@" >> "${log}"\n[ "$1" = "$FAIL_SCRIPT" ] && exit 1\nexit 0\n`,
  );
  await chmod(join(bin, 'node'), 0o755);
});
afterEach(() => rm(bin, { recursive: true }));

function runPreDeploy(env: Record<string, string> = {}) {
  // The one pre-deploy command, of the API, that production's and staging's Railway files share.
  const commands = RUN.api.deploy.preDeployCommand ?? [];
  let status: number | null = 0;
  for (const command of commands) {
    const [file, ...args] = execWords(command);
    status = spawnSync(file!, args, { env: { PATH: `${bin}:/usr/bin:/bin`, ...env } }).status;
    if (status !== 0) break;
  }
  return status;
}

const ran = async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean);

it('runs the migration, then the bootstrap, without a shell to interpret it', async () => {
  expect(RUN.api.deploy.preDeployCommand).toHaveLength(1);
  expect(runPreDeploy()).toBe(0);
  expect(await ran()).toEqual(['dist/migrate.js', 'dist/bootstrap.js']);
});

it('stops before the bootstrap and fails the deploy when the migration fails', async () => {
  expect(runPreDeploy({ FAIL_SCRIPT: 'dist/migrate.js' })).not.toBe(0);
  expect(await ran()).toEqual(['dist/migrate.js']);
});
