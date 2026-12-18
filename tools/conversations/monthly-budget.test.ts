/** The month's budget for the paid messaging runs (HAO-952 part 1): £250, counted off the machine's ledger. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MONTHLY_BUDGET, messagingSpentInMonthPence, monthlyBudgetRefusal } from './spend';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const ledger = (rows: object[]) => {
  const dir = mkdtempSync(join(tmpdir(), 'monthly-budget-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'spend.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return dir;
};
const start = (runId: string, kind: string) => ({
  t: 'start',
  runId,
  kind,
  at: '2026-12-01T01:00:00Z',
  projectedPence: 0,
  runCapPence: 0,
  dayCapPence: 0,
  cwd: '/',
});
const spend = (runId: string, at: string, pence: number) => ({ t: 'spend', runId, at, pence });
const DEC = new Date('2026-12-18T12:00:00Z');

describe('the monthly messaging budget', () => {
  it("is the captain's £250, and a month of the two kinds of run fits inside it", () => {
    expect(MONTHLY_BUDGET.pence).toBe(25_000);
    const month =
      MONTHLY_BUDGET.weeklyRunPence * MONTHLY_BUDGET.weeklyRunsPerMonth +
      MONTHLY_BUDGET.changeRunPence * MONTHLY_BUDGET.changeRunsPerMonth;
    expect(month).toBeLessThanOrEqual(MONTHLY_BUDGET.pence);
  });

  it('counts only this calendar month of the messaging kinds', () => {
    const dir = ledger([
      start('a', 'messaging-sweep'),
      spend('a', '2026-11-30T23:59:59Z', 4000),
      spend('a', '2026-12-02T10:00:00Z', 1200),
      start('b', 'eval-harness'),
      spend('b', '2026-12-15T10:00:00Z', 800),
      start('c', 'pr-gate'),
      spend('c', '2026-12-15T10:00:00Z', 9000),
      spend('a', '2027-01-01T00:00:00Z', 5000),
    ]);
    expect(messagingSpentInMonthPence(dir, DEC)).toBe(2000);
  });

  it('refuses a run whose cap would pass the month, naming what is left, and lets one that fits start', () => {
    const dir = ledger([start('a', 'messaging-sweep'), spend('a', '2026-12-02T10:00:00Z', 23_000)]);
    const refused = monthlyBudgetRefusal(dir, 3000, DEC);
    expect(refused).toMatch(/£20\.00 left after £230\.00 spent, and this run's cap is £30\.00/);
    expect(monthlyBudgetRefusal(dir, 2000, DEC)).toBeNull();
    // The next month starts clean.
    expect(monthlyBudgetRefusal(dir, 3000, new Date('2027-01-02T00:00:00Z'))).toBeNull();
  });
});
