/**
 * What happens to a saved playground case after Mark bad (HAO-1855 playground-fix-filing): the command
 * that files its fix, and the state the case is in, read from git.
 */
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** The folder the fix's pull request adds the case file to; a case is the same file there as here. */
export const CASE_FILE_DIR = 'tools/conversations/scenarios';
const CASE_ID = /^\d+-marked-bad$/;

/**
 * Runs the configured on-save command once with the case id and the saved file's path as its two
 * arguments, straight to the program with no shell. The case's words are never passed: the fix task reads
 * them from the file. A failing command is reported and never loses the saved case.
 */
export async function runOnSave(
  command: string | undefined,
  id: string,
  file: string,
  log: (message: string) => void = console.error,
): Promise<void> {
  if (!command) return;
  try {
    await run(command, [id, file], { timeout: 30_000 });
  } catch (error) {
    log(`on-save command failed for ${id}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export type FixState = 'saved' | 'fix_open' | 'fixed';

const git = (repo: string, args: string[]) =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/**
 * `fixed`: the case file is on main. `fix_open`: a branch other than main carries it. `saved`: no commit
 * has it yet. It follows the commit that added the file on any branch, so a renamed or deleted branch
 * ends the open state without a record to keep.
 */
export function fixStateOf(repo: string, id: string): FixState {
  if (!CASE_ID.test(id)) return 'saved';
  try {
    const mainRef = ['origin/main', 'main'].find((ref) => {
      try {
        git(repo, ['rev-parse', '--verify', '--quiet', ref]);
        return true;
      } catch {
        return false;
      }
    });
    const added = git(repo, [
      'log',
      '--all',
      '--diff-filter=A',
      '--format=%H',
      '--',
      `${CASE_FILE_DIR}/${id}.yaml`,
    ])
      .split('\n')
      .filter(Boolean);
    if (!added.length) return 'saved';
    if (mainRef) {
      for (const sha of added) {
        try {
          git(repo, ['merge-base', '--is-ancestor', sha, mainRef]);
          return 'fixed';
        } catch {
          // Not on main; try the next commit that added it.
        }
      }
    }
    return 'fix_open';
  } catch {
    // Not a git checkout, or git is missing: the case is still saved and the list still shows it.
    return 'saved';
  }
}
