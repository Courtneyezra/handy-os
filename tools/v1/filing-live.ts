/**
 * Live check of how the quote model files a line of work to a category and its sub-categories:
 * `pnpm evals:filing --live` files an invented line for every sub-category, the near misses between
 * neighbours and gas work with the real quote model, under the spend guard. It passes when at least
 * 90% of lines get the right category, 80% the right sub-category, and no gas line is filed.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FILING_CASES,
  enableSpendMeter,
  fileLine,
  filingRight,
  modelLayer,
  scoreFilings,
} from '@handy-os/agents';
import { beginGuard, noSpendFlags, releaseOnSignal } from '@handy-os/evals';
import { guardedClient, type CallRecord } from '../conversations/spend';

export const MIN_CATEGORY_RIGHT = 0.9;
export const MIN_SUBCATEGORY_RIGHT = 0.8;
/**
 * What one filing call costs, about: the guide is some 3,000 tokens of input and the answer a few
 * words, so a pound buys about a hundred calls. The check allowing this run (under US$2, about
 * £1.55) covers the whole run: this eval up to its cap, then `lines-refile --limit 25` on invented
 * quotes at the same rate, about 25p. The eval stops itself at its cap.
 */
export const PENCE_PER_CALL = 1;
export const EVAL_CAP_GBP = 1.2;

async function main() {
  if (process.argv.slice(2).join() !== '--live') throw new Error('Use --live for the guarded check');
  const runId = `filing-${Date.now()}-${randomUUID()}`;
  const out = join(process.cwd(), 'eval-results', runId);
  mkdirSync(out, { recursive: true });
  const guard = beginGuard({
    runId,
    kind: 'line-filing',
    projectedPence: FILING_CASES.length * PENCE_PER_CALL,
    flags: { ...noSpendFlags(), maxRunGbp: EVAL_CAP_GBP },
    log: (line) => console.error(line),
  });
  if (!guard) throw new Error('Spend guard refused; no model calls made');
  const release = releaseOnSignal(guard);
  enableSpendMeter();
  const calls: CallRecord[] = [];
  const client = guardedClient(modelLayer(), guard, (record) => calls.push(record));
  let failed: boolean;
  let outcome = 'error';
  try {
    const filed = [];
    for (const c of FILING_CASES) {
      const read = await fileLine(client, c.words);
      filed.push(read);
      const right = filingRight(c, read);
      const ok = c.gas ? read.gas : right.category && right.subcategories;
      console.log(
        `${ok ? 'ok  ' : 'MISS'} ${read.gas ? 'gas' : `${read.category}/${read.subcategories.join('+') || '-'}`} <- ${c.words}`,
      );
    }
    const score = scoreFilings(FILING_CASES, filed);
    const category = score.categoryRight / score.total;
    const subcategory = score.subcategoryRight / score.total;
    failed = category < MIN_CATEGORY_RIGHT || subcategory < MIN_SUBCATEGORY_RIGHT || score.gasFiled > 0;
    console.log(
      `category ${(category * 100).toFixed(1)}% sub-category ${(subcategory * 100).toFixed(1)}% gas filed ${score.gasFiled}/${score.gasLines}`,
    );
    writeFileSync(
      join(out, 'report.json'),
      JSON.stringify({ runId, score, category, subcategory, calls, filed }, null, 2),
    );
    outcome = failed ? 'quality-failed' : 'passed';
  } finally {
    guard.finish(outcome);
    release();
  }
  process.exitCode = failed ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 2;
});
