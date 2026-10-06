/**
 * Fails when a generator has something to write: what is committed is then behind its source.
 *
 *   node tools/check-generated.mjs <directory> -- <generator command...>
 *
 * It fingerprints the directory, runs the generator in the current working directory, and
 * fingerprints it again. Any difference is a failure, and the files the generator wrote are left in
 * place to be read and committed.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const split = process.argv.indexOf('--');
const directory = process.argv[2];
const command = split > 0 ? process.argv.slice(split + 1) : [];
if (!directory || split !== 3 || !command.length) {
  console.error('usage: node tools/check-generated.mjs <directory> -- <generator command...>');
  process.exit(2);
}

/** Every file under the directory with the sha256 of its bytes. */
function fingerprint(dir) {
  const files = new Map();
  if (!fs.existsSync(dir)) return files;
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files.set(path.relative(dir, file), createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
  }
  return files;
}

const before = fingerprint(directory);
const run = spawnSync(command[0], command.slice(1), { stdio: ['ignore', 'ignore', 'inherit'] });
if (run.error || run.status !== 0) {
  console.error(
    `${command.join(' ')} failed${run.error ? `: ${run.error.message}` : ` with exit code ${run.status}`}`,
  );
  process.exit(1);
}
const after = fingerprint(directory);

const changed = [...new Set([...before.keys(), ...after.keys()])]
  .filter((f) => before.get(f) !== after.get(f))
  .sort();
if (changed.length) {
  console.error(`${directory} is behind its source. \`${command.join(' ')}\` wrote:`);
  for (const f of changed)
    console.error(`  ${before.has(f) ? (after.has(f) ? 'changed' : 'removed') : 'new'}  ${f}`);
  console.error('Read what it wrote and commit it with the change that caused it.');
  process.exit(1);
}
console.log(`${directory}: up to date with its source`);
