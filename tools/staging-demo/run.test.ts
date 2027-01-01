/**
 * The staging demo loop's rules. Source: the master plan's milestone 4 (HAO-1940's plan card), the
 * staging-demo part's acceptance 2, 4 and 5. The doors are stand-ins here: what is tested is what the
 * run decides, never what a door did.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { demoLoopName, playDemoLoop, refusalFor, Stuck, STAGES, type DemoDoors, type Stage } from './run';

const staging = {
  HANDY_HOST: 'staging',
  STRIPE_SECRET_KEY: 'sk_test_invented',
  STAGING_DEMO_LOOP: 'on',
};
const at = new Date('2026-12-31T06:00:00Z');

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'demo-loop-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function doorsThat(
  behave: Partial<Record<Stage, () => Promise<string>>> = {},
  seen: Stage[] = [],
): DemoDoors {
  return Object.fromEntries(
    STAGES.map((stage) => [
      stage,
      async () => {
        seen.push(stage);
        return behave[stage] ? behave[stage]() : `${stage} ok`;
      },
    ]),
  ) as unknown as DemoDoors;
}

const play = (o: { env?: Record<string, string>; doors: DemoDoors; spend?: () => Promise<number> }) =>
  playDemoLoop({
    env: o.env ?? staging,
    doors: o.doors,
    now: () => at,
    spendNowPence: o.spend ?? (async () => 0),
    guardDir: dir,
    log: () => {},
  });

describe('the loop refuses to start', () => {
  it.each([
    ['HANDY_HOST is not set', { ...staging, HANDY_HOST: '' }, /HANDY_HOST is not set/],
    ['HANDY_HOST is production', { ...staging, HANDY_HOST: 'production' }, /"production".*only on staging/],
    [
      'Stripe is in live mode',
      { ...staging, STRIPE_SECRET_KEY: 'sk_live_invented' },
      /not a Stripe test-mode key/,
    ],
    ['Stripe has no key', { ...staging, STRIPE_SECRET_KEY: '' }, /not a Stripe test-mode key/],
    [
      'the database is production\u2019s',
      {
        ...staging,
        HANDY_PRODUCTION_HOST_MARKER: 'prodendpoint',
        DATABASE_URL: 'postgres://u:p@ep-prodendpoint.example.invalid/db',
      },
      /carries HANDY_PRODUCTION_HOST_MARKER/,
    ],
    ['the switch is off', { ...staging, STAGING_DEMO_LOOP: '' }, /switched off/],
  ])('when %s', async (_name, env, reason) => {
    const seen: Stage[] = [];
    const report = await play({ env, doors: doorsThat({}, seen) });
    expect(report.status).toBe('refused');
    expect(report.reason).toMatch(reason);
    expect(seen).toEqual([]);
    expect(refusalFor(env)).toMatch(reason);
  });

  it('on staging in test mode with the switch on', () => {
    expect(refusalFor(staging)).toBeNull();
  });
});

describe('a run on staging', () => {
  it('names the customer Demo loop and the date, and records every stage it passed', async () => {
    const report = await play({ doors: doorsThat() });
    expect(demoLoopName(at)).toBe('Demo loop 31 Dec 2026');
    expect(report.name).toBe('Demo loop 31 Dec 2026');
    expect(report.status).toBe('completed');
    expect(report.firstStuck).toBeNull();
    expect(report.stages.map((s) => [s.stage, s.passed])).toEqual(STAGES.map((stage) => [stage, true]));
  });

  it('stops at the first stage the product did not take further, and records it', async () => {
    const seen: Stage[] = [];
    const report = await play({
      doors: doorsThat(
        {
          arrived: async () => Promise.reject(new Stuck('the door held the arrival for the customer’s yes')),
        },
        seen,
      ),
    });
    expect(report.status).toBe('stopped');
    expect(report.firstStuck).toBe('arrived');
    expect(report.reason).toBe('arrived: the door held the arrival for the customer’s yes');
    expect(report.stages.at(-1)).toEqual({
      stage: 'arrived',
      passed: false,
      detail: 'the door held the arrival for the customer’s yes',
    });
    expect(seen.at(-1)).toBe('arrived');
    expect(seen).not.toContain('completed');
  });

  it('accounts for model spend even when the stage that used it cannot pass', async () => {
    let spent = 0;
    const report = await play({
      doors: doorsThat({
        scoped: async () => {
          spent = 21;
          throw new Stuck('the desk did not open a job');
        },
      }),
      spend: async () => spent,
    });
    expect(report).toMatchObject({ status: 'stopped', firstStuck: 'scoped', spentPence: 21 });
  });

  it('stops when the run passes the £1 cap, and records why', async () => {
    let spent = 0;
    const seen: Stage[] = [];
    const report = await play({
      doors: doorsThat({ priced: async () => ((spent = 130), 'priced') }, seen),
      spend: async () => spent,
    });
    expect(report.status).toBe('capped');
    expect(report.reason).toMatch(/£1\.30.*£1\.00 cap/);
    expect(seen.at(-1)).toBe('priced');
    expect(report.spentPence).toBe(130);
  });

  it('is refused once the last 24 hours have left no room under the £1 day cap', async () => {
    let spent = 0;
    const first = await play({
      doors: doorsThat({ priced: async () => ((spent = 90), 'priced') }, []),
      spend: async () => spent,
    });
    expect(first.status).toBe('completed');
    const seen: Stage[] = [];
    const second = await play({ doors: doorsThat({}, seen) });
    expect(second.status).toBe('capped');
    expect(second.reason).toMatch(/24 hours/);
    expect(seen).toEqual([]);
  });
});
