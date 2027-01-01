/**
 * The daily demo loop's orchestration (docs/staging.md, "The daily demo loop"): refusals, the
 * spend guard, the stage list and what is recorded. The doors that touch staging are in ./doors.ts.
 */
import { randomUUID } from 'node:crypto';
import { databaseHost } from '@handy-os/contracts';
import { beginGuard, gbp, type SpendFlags } from '@handy-os/evals';

/** In the order the loop walks them. The run stops at the first one it cannot pass. */
export const STAGES = [
  'enquiry',
  'scoped',
  'priced',
  'quote_link',
  'paid_and_booked',
  'on_my_way',
  'arrived',
  'completed',
  'balance_paid',
  'aftercare',
] as const;
export type Stage = (typeof STAGES)[number];

/** A model-spend cap of £1 a day (the plan's acceptance 4), and for one run too, so a run cannot use the whole day. */
export const DAILY_CAP_GBP = 1;
/** What one loop is expected to cost the models, in pence: the desk's reading and the quote agent's price. */
export const PROJECTED_PENCE = 40;

/** What a door says when the product did not take the loop further: the reason is recorded, not thrown past. */
export class Stuck extends Error {}

export interface DemoContext {
  /** `Demo loop 31 Dec 2026`: the customer's name, which Oversee's search matches. */
  name: string;
  startedAt: Date;
}

/** One door per stage: it acts, waits for the product to show the stage reached, and answers what it saw. */
export type DemoDoors = Record<Stage, (context: DemoContext) => Promise<string>>;

export interface StageRecord {
  stage: Stage;
  passed: boolean;
  detail: string;
}

export interface DemoReport {
  runId: string;
  name: string;
  status: 'completed' | 'stopped' | 'capped' | 'refused';
  /** Why a run that did not complete did not. */
  reason: string | null;
  stages: StageRecord[];
  /** The first stage the run could not pass, null when it passed them all. */
  firstStuck: Stage | null;
  spentPence: number;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const demoLoopName = (now: Date): string =>
  `Demo loop ${now.getUTCDate()} ${MONTHS[now.getUTCMonth()]} ${now.getUTCFullYear()}`;

export const demoEnabled = (env: Record<string, string | undefined>): boolean =>
  env.STAGING_DEMO_LOOP?.trim() === 'on';

export function refusalFor(env: Record<string, string | undefined>): string | null {
  const host = env.HANDY_HOST?.trim();
  if (host !== 'staging')
    return `refused: HANDY_HOST is ${host ? `"${host}"` : 'not set'}, and the demo loop runs only on staging`;
  // NODE_ENV is production on staging too, so only the database host tells the two apart here.
  const marker = env.HANDY_PRODUCTION_HOST_MARKER?.trim() ?? '';
  const dbHost = databaseHost(env.DATABASE_URL?.trim() ?? '');
  if (marker.length >= 8 && dbHost?.includes(marker))
    return `refused: the database host carries HANDY_PRODUCTION_HOST_MARKER, so it is production's`;
  const key = env.STRIPE_SECRET_KEY?.trim() ?? '';
  if (!key.startsWith('sk_test_'))
    return 'refused: STRIPE_SECRET_KEY is not a Stripe test-mode key, and the demo loop pays only in test mode';
  if (!demoEnabled(env)) return 'refused: STAGING_DEMO_LOOP is not "on", so the loop is switched off';
  return null;
}

export interface PlayOptions {
  env: Record<string, string | undefined>;
  doors: DemoDoors;
  now?: () => Date;
  /** Model spend so far on the staging account, in pence; the guard is told each stage's difference. */
  spendNowPence: () => Promise<number>;
  guardDir?: string;
  log?: (line: string) => void;
}

export async function playDemoLoop(o: PlayOptions): Promise<DemoReport> {
  const log = o.log ?? console.log;
  const now = o.now ?? (() => new Date());
  const startedAt = now();
  const context: DemoContext = { name: demoLoopName(startedAt), startedAt };
  const report: DemoReport = {
    runId: randomUUID(),
    name: context.name,
    status: 'completed',
    reason: null,
    stages: [],
    firstStuck: null,
    spentPence: 0,
  };
  const end = (status: DemoReport['status'], reason: string | null): DemoReport => {
    report.status = status;
    report.reason = reason;
    return report;
  };
  const refusal = refusalFor(o.env);
  if (refusal) return end('refused', refusal);

  const flags: SpendFlags = { maxRunGbp: DAILY_CAP_GBP, maxDayGbp: DAILY_CAP_GBP, allowParallel: false };
  const refused: string[] = [];
  const guard = beginGuard({
    runId: report.runId,
    kind: 'staging-demo',
    projectedPence: PROJECTED_PENCE,
    flags,
    log: (line) => {
      if (line.startsWith('REFUSED: ')) refused.push(line.slice('REFUSED: '.length));
      log(line);
    },
    ...(o.guardDir ? { dir: o.guardDir } : {}),
    now,
  });
  if (!guard) return end('capped', refused[0] ?? 'the spend guard refused the run');

  try {
    let before: number;
    try {
      before = await o.spendNowPence();
    } catch (error) {
      return end('capped', error instanceof Error ? error.message : 'could not read model spend');
    }
    for (const stage of STAGES) {
      try {
        const detail = await o.doors[stage](context);
        report.stages.push({ stage, passed: true, detail });
        log(`${stage}: passed (${detail})`);
      } catch (error) {
        // A database, browser or HTTP exception can include a private URL or credential.
        const why = error instanceof Stuck ? error.message : 'the stage failed without a safe diagnostic';
        report.stages.push({ stage, passed: false, detail: why });
        report.firstStuck = stage;
        log(`${stage}: could not pass (${why})`);
      }
      let after: number;
      try {
        after = await o.spendNowPence();
      } catch (error) {
        return end('capped', error instanceof Error ? error.message : 'could not read model spend');
      }
      const verdict = guard.add(after - before);
      before = after;
      report.spentPence = verdict.spentPence;
      const attempted = report.stages.at(-1)!;
      if (!attempted.passed) return end('stopped', `${stage}: ${attempted.detail}`);
      if (verdict.stop) {
        log(`stopped after ${stage}: ${verdict.stop} (${gbp(verdict.spentPence)} this run)`);
        return end('capped', verdict.stop);
      }
    }
    return end('completed', null);
  } finally {
    guard.finish(report.status);
  }
}
