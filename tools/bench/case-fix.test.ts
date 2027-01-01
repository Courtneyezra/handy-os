/**
 * HAO-1855 playground-fix-filing: acceptance 1 (the on-save command, with a recording command) and
 * acceptance 2 (each case's state read from git, on a fixture repository).
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { CASE_FILE_DIR, fixStateOf, runOnSave } from './case-fix';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'case-fix-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    cwd,
    stdio: 'pipe',
  });

it('runs the command once with the case id and file path, and never the words', async () => {
  const dir = tmp();
  const record = join(dir, 'calls.txt');
  const command = join(dir, 'record.sh');
  writeFileSync(command, `#!/bin/sh\nprintf '%s|' "$#" "$@" >> '${record}'\n`);
  chmodSync(command, 0o755);
  await runOnSave(command, '301-marked-bad', '/cases/301-marked-bad.yaml');
  expect(readFileSync(record, 'utf8')).toBe('2|301-marked-bad|/cases/301-marked-bad.yaml|');
});

it('keeps the saved case when the command fails, and does nothing when none is set', async () => {
  const logs: string[] = [];
  await runOnSave('/no/such/command', '302-marked-bad', '/x.yaml', (m) => logs.push(m));
  expect(logs).toEqual([expect.stringContaining('on-save command failed for 302-marked-bad')]);
  await expect(runOnSave(undefined, '302-marked-bad', '/x.yaml')).resolves.toBeUndefined();
});

it('reads saved, fix open and fixed from the branches that carry the case file', () => {
  const repo = tmp();
  git(repo, 'init', '-q', '-b', 'main');
  mkdirSync(join(repo, CASE_FILE_DIR), { recursive: true });
  writeFileSync(join(repo, 'README.md'), 'x\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'first');
  const caseFile = (id: string) => join(repo, CASE_FILE_DIR, `${id}.yaml`);

  git(repo, 'checkout', '-q', '-b', 'inf/fix-open');
  writeFileSync(caseFile('402-marked-bad'), 'a: 1\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'fix open');
  git(repo, 'checkout', '-q', 'main');
  mkdirSync(join(repo, CASE_FILE_DIR), { recursive: true });
  writeFileSync(caseFile('403-marked-bad'), 'a: 1\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'fixed');
  writeFileSync(caseFile('401-marked-bad'), 'a: 1\n'); // on disk only: not committed anywhere

  expect(fixStateOf(repo, '401-marked-bad')).toBe('saved');
  expect(fixStateOf(repo, '402-marked-bad')).toBe('fix_open');
  expect(fixStateOf(repo, '403-marked-bad')).toBe('fixed');
  expect(fixStateOf(repo, '../escape')).toBe('saved');
});
