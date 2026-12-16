/**
 * Live proof of the AI's line filing, run by hand and never in the suite: `FILING_PROOF=live` uses the
 * real quote model under one spend guard, `FILING_PROOF=dry` the same steps with scripted answers to
 * check the plumbing. `PROOF_OUT` names the folder the observations are written to. Every person,
 * number and address is invented.
 *
 * It files invented jobs through the production quote prompt, re-files an invented moved-over quote with
 * `lines-refile` (preview, apply, apply again), compares what money would charge and withhold before and
 * after, then redrafts moved-over lines through the quote agent's drafting path.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FILING_CASES,
  FakeModelClient,
  enableSpendMeter,
  fileLine,
  filingRight,
  modelLayer,
  scoreFilings,
  runQuoteAgent,
  type ModelClient,
} from '@handy-os/agents';
import { subcategoriesFor, type JobCategory } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { ensureBusiness } from '@handy-os/db/production';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import { beginGuard, noSpendFlags } from '@handy-os/evals';
import { handymanPayPence, vatWithin } from '@handy-os/domain';
import { cisDeduction, jobWithinCis, payoutLines, pricedLinesOfQuote } from '@handy-os/money';
import { quoteAgentTools } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import { loadQuoteVersion, recordImportedQuote } from '@handy-os/quoting';
import {
  OPERATOR_ACTOR,
  parseOperatorArgs,
  runOperator,
  type OperatorConfig,
} from '../../apps/api/src/operator-commands';
import { ensureProductionSenders } from '../../apps/api/src/production-senders';
import { draftWithQuoteAgent } from '../../apps/worker/src/quote-agent-lane';
import { guardedClient, type CallRecord } from '../conversations/spend';

const MODE = process.env.FILING_PROOF;
const OUT = process.env.PROOF_OUT ?? '/tmp/filing-proof';
/** Under US$2 is about £1.55; the guard stops the run at this, retries and fallbacks included. */
const CAP_GBP = 1.4;
const NOW = new Date('2026-11-04T10:00:00Z');

const config: OperatorConfig = {
  businessId: '018f6c2e-7b4a-7c3d-8e1f-9a0b1c2d3e50',
  businessTradingName: 'Invented Services',
  staging: false,
  twilioFromNumber: '+441632960000',
  resendFromEmail: 'desk@example.invalid',
};

let t: TestDatabase;
let client: ModelClient;
let finish: (outcome: string) => void = () => {};
const calls: CallRecord[] = [];
const note = (name: string, value: unknown) => {
  writeFileSync(join(OUT, `${name}.json`), JSON.stringify(value, null, 2));
};

/** Scripted stand-ins, for the dry mode only: what the real model is asked is the same. */
const scripted = new FakeModelClient({
  specialist: ({ user }) =>
    /Catalogue/.test(user)
      ? {
          lines: [
            {
              line_key: 'line_1',
              description: 'Replace one ceiling light fitting in the hall',
              hours: 1,
              category: 'electrical_minor',
              subcategory: 'light_fittings',
              materials: [],
              confidence: 0.9,
              assumptions: [],
              not_included: [],
            },
          ],
          open_questions: [],
          no_catalogue_match: [],
          explanation: 'Replace the fitting.',
        }
      : /gas|boiler/i.test(user)
        ? { gas: true, category: null, subcategories: [] }
        : /electric shower/i.test(user)
          ? {
              gas: false,
              category: 'bathroom_fitting',
              subcategories: ['shower_screens', 'sockets_switches'],
            }
          : /tap/i.test(user)
            ? { gas: false, category: 'plumbing_minor', subcategories: ['taps'] }
            : /socket/i.test(user)
              ? { gas: false, category: 'electrical_minor', subcategories: ['sockets_switches'] }
              : { gas: false, category: 'shelving', subcategories: ['shelves'] },
});

beforeAll(async () => {
  if (MODE !== 'live' && MODE !== 'dry') return;
  mkdirSync(OUT, { recursive: true });
  t = await createTestDatabase();
  if (MODE === 'dry') {
    client = scripted;
    return;
  }
  const guard = beginGuard({
    runId: `filing-proof-${Date.now()}-${randomUUID()}`,
    kind: 'line-filing',
    projectedPence: Math.round(CAP_GBP * 100),
    flags: { ...noSpendFlags(), maxRunGbp: CAP_GBP },
    log: (line) => console.error(line),
  });
  if (!guard) throw new Error('Spend guard refused; no model calls made');
  enableSpendMeter();
  finish = (outcome) => guard.finish(outcome);
  client = guardedClient(modelLayer(), guard, (record) => calls.push(record));
}, 180_000);

afterAll(async () => {
  if (MODE !== 'live' && MODE !== 'dry') return;
  note('calls', {
    scope: 'this run only; earlier runs are in their own files',
    count: calls.length,
    pence: calls.reduce((sum, c) => sum + (c.costPence ?? 0), 0),
    errors: calls.filter((c) => c.error).map((c) => c.error),
  });
  finish('done');
  await t?.close();
});

type StoredLine = {
  description: string;
  category: string;
  subcategories: string[];
  allowances?: string[];
};

/** Whether every skill a line holds belongs to its own category: a skill of another trade is not its work. */
const skillsFit = (line: StoredLine) =>
  subcategoriesFor(line.category as JobCategory, line.subcategories).length === line.subcategories.length;

/**
 * Why a stored TV draft is wrong, or null. Each line may hold only the skills its own words need (a mount
 * the bracket, cable work the cables, a line for both either), and across the job the draft holds both
 * skills or none: one handyman must be able to do all of it, and none is the whole-category fallback.
 */
export function tvFilingProblem(lines: readonly StoredLine[]): string | null {
  // A combined line may name only the mount and carry the cable work as its trunking or cable parts.
  const work = (l: StoredLine) => [l.description, ...(l.allowances ?? [])].join(' ');
  const mounts = (l: StoredLine) => /mount|bracket/i.test(l.description);
  const cables = (l: StoredLine) => /\b(cables?|cabling|wires?|wiring|trunking)\b/i.test(work(l));
  if (!lines.some(mounts) || !lines.some(cables)) return 'the draft lacks the mount or the cable work';
  for (const line of lines) {
    if (!mounts(line) && !cables(line)) return `"${line.description}" is not TV mount or cable work`;
    if (line.category !== 'tv_mounting') return `"${line.description}" is not filed to tv_mounting`;
    const allowed = [
      ...(mounts(line) || !cables(line) ? ['tv_bracket'] : []),
      ...(cables(line) || !mounts(line) ? ['tv_cables'] : []),
    ];
    const stray = line.subcategories.filter((skill) => !allowed.includes(skill));
    if (stray.length) return `"${line.description}" holds ${stray.join('+')}, which its work does not need`;
  }
  const held = new Set(lines.flatMap((line) => line.subcategories));
  if (held.size && !(held.has('tv_bracket') && held.has('tv_cables')))
    return `the job holds ${[...held].join('+')}, not both skills or none`;
  return null;
}

describe('the TV filing check of the proof', () => {
  const mount = { description: 'Wall mount a 55 inch TV', category: 'tv_mounting' };
  const cable = { description: 'Hide the TV cables in trunking', category: 'tv_mounting' };
  it('accepts two lines, a combined line, a cabling line and a whole-category fallback', () => {
    expect(
      tvFilingProblem([
        { ...mount, subcategories: ['tv_bracket'] },
        { description: 'Hide TV cabling', category: 'tv_mounting', subcategories: ['tv_cables'] },
      ]),
    ).toBeNull();
    expect(
      tvFilingProblem([
        { ...mount, subcategories: ['tv_bracket'] },
        { ...cable, subcategories: ['tv_cables'] },
      ]),
    ).toBeNull();
    expect(
      tvFilingProblem([
        {
          description: 'Fit TV bracket and conceal wiring',
          category: 'tv_mounting',
          subcategories: ['tv_bracket', 'tv_cables'],
        },
      ]),
    ).toBeNull();
    expect(
      tvFilingProblem([
        { ...mount, subcategories: [] },
        { ...cable, subcategories: [] },
      ]),
    ).toBeNull();
    // One line holding both pieces of work, with the whole-category fallback.
    expect(
      tvFilingProblem([
        { description: 'Fit TV bracket and conceal wiring', category: 'tv_mounting', subcategories: [] },
      ]),
    ).toBeNull();
  });
  it('accepts the combined line the real model drafted, whose cable work is its trunking part', () => {
    expect(
      tvFilingProblem([
        {
          description: 'Fit one wall-mounted TV on bracket',
          category: 'tv_mounting',
          subcategories: ['tv_bracket', 'tv_cables'],
          allowances: [
            'Tilting TV bracket, up to 55 inch',
            'Plastic cable trunking, 50mm x 25mm, 1.5m length',
          ],
        },
      ]),
    ).toBeNull();
    // The same words with no cable part drafted are a draft lacking the cable work.
    expect(
      tvFilingProblem([
        {
          description: 'Fit one wall-mounted TV on bracket',
          category: 'tv_mounting',
          subcategories: ['tv_bracket', 'tv_cables'],
          allowances: ['Tilting TV bracket, up to 55 inch'],
        },
      ]),
    ).toMatch(/lacks/);
  });
  it('rejects swapped skills, a missing draft and a missing piece of work', () => {
    expect(
      tvFilingProblem([
        { ...mount, subcategories: ['tv_cables'] },
        { ...cable, subcategories: ['tv_bracket'] },
      ]),
    ).toMatch(/holds/);
    expect(
      tvFilingProblem([
        { ...mount, subcategories: ['tv_bracket'] },
        { ...cable, subcategories: [] },
      ]),
    ).toMatch(/not both skills or none/);
    expect(
      tvFilingProblem([
        { ...mount, subcategories: [] },
        { ...cable, subcategories: ['tv_cables'] },
      ]),
    ).toMatch(/not both skills or none/);
    expect(tvFilingProblem([])).toMatch(/lacks/);
    expect(tvFilingProblem([{ ...mount, subcategories: ['tv_bracket'] }])).toMatch(/lacks/);
    expect(
      tvFilingProblem([
        { ...mount, subcategories: [] },
        { ...cable, subcategories: [] },
        { description: 'Paint the hallway', category: 'tv_mounting', subcategories: [] },
      ]),
    ).toMatch(/not TV mount or cable work/);
    expect(
      tvFilingProblem([
        { ...mount, category: 'other', subcategories: [] },
        { ...cable, subcategories: [] },
      ]),
    ).toMatch(/tv_mounting/);
  });
});

/** Why an eval score fails the bar the check allows, or null. */
export function evalProblem(score: {
  total: number;
  categoryRight: number;
  subcategoryRight: number;
  gasFiled: number;
}): string | null {
  if (score.categoryRight / score.total < 0.9) return 'fewer than 90% of lines got the right category';
  if (score.subcategoryRight / score.total < 0.8)
    return 'fewer than 80% of lines got the right sub-categories';
  if (score.gasFiled > 0) return 'a gas line was filed';
  return null;
}

type Drafted = {
  failed?: string;
  error?: string | null;
  gasWork?: boolean | null;
  stored?: StoredLine[];
};

/** Why the production-prompt drafts are wrong, or null. */
export function productionProblem(result: Record<string, Drafted>): string | null {
  for (const [name, got] of Object.entries(result)) if (got.failed) return `${name} threw: ${got.failed}`;
  const lines = (name: string) => result[name]?.stored ?? [];
  const only = (name: string) => (lines(name).length === 1 ? lines(name)[0]! : null);
  const light = only('light');
  if (
    !light ||
    !/light|fitting|pendant/i.test(light.description) ||
    light.category !== 'electrical_minor' ||
    !light.subcategories.includes('light_fittings') ||
    !skillsFit(light)
  )
    return 'the light fitting is not one line filed to electrical_minor with light_fittings';
  const alarm = only('battery_alarm');
  if (
    !alarm ||
    !/alarm|battery/i.test(alarm.description) ||
    alarm.category !== 'general_fixing' ||
    !skillsFit(alarm)
  )
    return 'the battery alarm is not one general_fixing line';
  const tv = tvFilingProblem(lines('tv_mount'));
  if (tv) return tv;
  const tap = only('boiler_and_tap');
  if (!tap || /boiler/i.test(JSON.stringify(result.boiler_and_tap)))
    return 'the tap beside a boiler is not one line without the boiler';
  if (!/\btap\b/i.test(tap.description) || tap.category !== 'plumbing_minor' || !skillsFit(tap))
    return 'the line beside a boiler is not the tap, filed to plumbing_minor with plumbing skills';
  if (/\bgas\b/i.test(JSON.stringify(result.boiler_and_tap?.stored)))
    return 'the tap beside a boiler was charged for a gas part';
  if (result.boiler_and_tap?.gasWork !== true) return 'the boiler beside a tap did not set the gas flag';
  if (result.boiler_only?.stored) return 'the boiler alone was drafted';
  if (!/gas work only/.test(result.boiler_only?.error ?? ''))
    return 'the boiler alone was refused for another reason';
  return null;
}

/** Why a re-run of the operator command is wrong, or null: both calls must succeed. */
export const repeatProblem = (previewCode: number, confirmCode: number): string | null =>
  previewCode !== 0 || confirmCode !== 0 ? 'a repeat of the command failed' : null;

describe('the proof checks reject what they are there to catch', () => {
  const good = { total: 100, categoryRight: 95, subcategoryRight: 90, gasFiled: 0 };
  it('fails an eval score under either bar or with a gas line filed', () => {
    expect(evalProblem(good)).toBeNull();
    expect(evalProblem({ ...good, categoryRight: 85 })).toMatch(/category/);
    expect(evalProblem({ ...good, subcategoryRight: 70 })).toMatch(/sub-categories/);
    expect(evalProblem({ ...good, gasFiled: 1 })).toMatch(/gas/);
  });
  const tv = [
    {
      description: 'Fit TV bracket and conceal wiring',
      category: 'tv_mounting',
      subcategories: ['tv_bracket', 'tv_cables'],
    },
  ];
  const ok: Record<string, Drafted> = {
    light: {
      stored: [
        {
          description: 'Replace a light fitting',
          category: 'electrical_minor',
          subcategories: ['light_fittings'],
        },
      ],
    },
    battery_alarm: {
      stored: [{ description: 'Replace the battery alarm', category: 'general_fixing', subcategories: [] }],
    },
    tv_mount: { stored: tv },
    boiler_and_tap: {
      gasWork: true,
      stored: [{ description: 'Replace a tap', category: 'plumbing_minor', subcategories: [] }],
    },
    boiler_only: { error: 'the draft is gas work only, which is not priced' },
  };
  it('fails a wrong production result', () => {
    expect(productionProblem(ok)).toBeNull();
    expect(productionProblem({ ...ok, tv_mount: { failed: 'boom' } })).toMatch(/threw/);
    expect(
      productionProblem({
        ...ok,
        battery_alarm: { stored: [{ ...ok.battery_alarm!.stored![0]!, category: 'electrical_minor' }] },
      }),
    ).toMatch(/battery/);
    expect(productionProblem({ ...ok, boiler_and_tap: { ...ok.boiler_and_tap, gasWork: false } })).toMatch(
      /gas flag/,
    );
    expect(productionProblem({ ...ok, boiler_only: { error: 'the draft has no lines' } })).toMatch(
      /another reason/,
    );
    const alarm = ok.battery_alarm!.stored![0]!;
    expect(
      productionProblem({
        ...ok,
        battery_alarm: { stored: [{ ...alarm, subcategories: ['mains_alarms_doorbells'] }] },
      }),
    ).toMatch(/battery/);
    expect(
      productionProblem({
        ...ok,
        boiler_and_tap: {
          gasWork: true,
          stored: [{ ...ok.boiler_and_tap!.stored![0]!, subcategories: ['light_fittings'] }],
        },
      }),
    ).toMatch(/plumbing skills/);
    expect(
      productionProblem({
        ...ok,
        boiler_and_tap: {
          gasWork: true,
          stored: [{ ...ok.boiler_and_tap!.stored![0]!, allowances: ['gas valve'] }],
        },
      }),
    ).toMatch(/gas part/);
    const shelves = { description: 'Put up three shelves', category: 'shelving', subcategories: ['shelves'] };
    expect(productionProblem({ ...ok, boiler_and_tap: { gasWork: true, stored: [shelves] } })).toMatch(
      /not the tap/,
    );
    expect(productionProblem({ ...ok, light: { stored: [shelves] } })).toMatch(/light fitting/);
    expect(
      productionProblem({
        ...ok,
        battery_alarm: { stored: [{ ...shelves, category: 'general_fixing' }] },
      }),
    ).toMatch(/battery/);
    expect(
      productionProblem({ ...ok, tv_mount: { stored: [...tv, { ...shelves, category: 'tv_mounting' }] } }),
    ).toMatch(/not TV mount or cable work/);
  });
  it('fails a repeat command that did not succeed', () => {
    expect(repeatProblem(0, 0)).toBeNull();
    expect(repeatProblem(1, 0)).toMatch(/failed/);
    expect(repeatProblem(0, 2)).toMatch(/failed/);
  });
});

const proof = MODE === 'live' || MODE === 'dry' ? describe : describe.skip;

proof('the filing proof', () => {
  it('files the invented eval lines to the right category and sub-categories', async () => {
    if (MODE === 'dry') return;
    const filed: Awaited<ReturnType<typeof fileLine>>[] = [];
    for (const c of FILING_CASES) filed.push(await fileLine(client, c.words));
    const score = scoreFilings(FILING_CASES, filed);
    note('eval', {
      score,
      misses: FILING_CASES.map((c, i) => ({
        words: c.words,
        read: filed[i],
        right: c.gas ? { category: filed[i]!.gas, subcategories: filed[i]!.gas } : filingRight(c, filed[i]!),
      }))
        .filter((m) => !(m.right.category && m.right.subcategories))
        .slice(0, 40),
    });
    expect(evalProblem(score)).toBeNull();
  }, 600_000);

  it('drafts invented jobs through the production quote prompt', async () => {
    const business = (await seedTestBusinesses(t.db)).first;
    const handyman = await addTestHandyman(t.db, business, { skills: ['other'], radiusMiles: 20, now: NOW });
    const jobs: Record<string, string[]> = {
      light: ['Replace one ceiling light fitting in the hall'],
      battery_alarm: ['Replace the battery smoke alarm on the landing'],
      tv_mount: ['Wall mount a 55 inch TV in the lounge', 'Hide the TV cables in trunking'],
      boiler_and_tap: ['Replace a dripping kitchen tap', 'Service the gas boiler'],
      boiler_only: ['Service the gas boiler'],
    };
    const result: Record<string, unknown> = {};
    for (const [name, titles] of Object.entries(jobs)) {
      const jobId = await addTestJob(t.db, business, {
        customerPartyId: business.parties.customer,
        skills: ['other'],
        postcode: 'NG9 1AA',
        title: titles.join(' and '),
      });
      const run = await draftWithQuoteAgent(
        t.db,
        business,
        {
          jobId,
          handymanPartyId: handyman,
          // The desk's reading files the TV job's two lines as it goes; the other jobs reach the agent unfiled.
          intakeLines: titles.map((title, i) => ({
            lineKey: `line_${i + 1}`,
            title,
            ...(name === 'tv_mount'
              ? { category: 'tv_mounting', subcategories: [i === 0 ? 'tv_bracket' : 'tv_cables'] }
              : {}),
          })),
        },
        { client, vroom: null, now: () => NOW },
      ).catch((error: unknown) => ({ failed: String(error) }));
      if ('failed' in run) {
        result[name] = { failed: run.failed };
        continue;
      }
      const stored = run.drafted
        ? await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, run.drafted!.versionId))
        : null;
      result[name] = {
        error: run.run.error ?? null,
        gasWork: run.run.draft?.gasWork ?? null,
        stored: stored?.lines.map((l) => ({
          description: l.description,
          category: l.category,
          subcategories: l.subcategories,
          materialsPence: l.materialsPence,
          allowances: (l as { materials?: { name: string }[] }).materials?.map((m) => m.name) ?? [],
        })),
      };
    }
    note('production-prompt', result);
    if (MODE === 'dry') return;
    expect(productionProblem(result as Record<string, Drafted>)).toBeNull();
  }, 600_000);

  it('re-files moved-over lines, leaves every pound and the withholding as it was, and does nothing twice', async () => {
    await ensureBusiness(t.db, {
      id: config.businessId,
      slug: 'invented-services',
      tradingName: config.businessTradingName,
    });
    await ensureProductionSenders(t.db, config);
    const business = { businessId: config.businessId };
    const handyman = await addTestHandyman(t.db, business as never, {
      skills: ['other'],
      radiusMiles: 20,
      now: NOW,
    });
    const customer = (
      await t.admin<{ id: string }>('select id from parties where business_id = $1 limit 1', [
        config.businessId,
      ])
    )[0]?.id;
    const words = [
      'Replace the electric shower in the bathroom',
      'Replace one ceiling light fitting',
      'Replace a socket',
      'Put up three shelves in the alcove',
      'Fix the dripping kitchen tap',
      'Repair the boiler and issue a Gas Safe certificate',
      'Wall mount a 55 inch TV and hide the cables',
      'Paint the box room walls',
    ];
    const jobId = await addTestJob(t.db, business as never, {
      customerPartyId: customer ?? handyman,
      skills: ['other'],
      postcode: 'NG9 1AA',
      title: 'Moved-over quote',
    });
    const quoted = await withBusiness(t.db, business as never, (scope) =>
      recordImportedQuote(scope, {
        jobId,
        sourceKey: `proof:refile:${jobId}`,
        standing: 'approved',
        approvedByPartyId: handyman,
        agreedLabourSharePercent: 60,
        lines: words.map((description, i) => ({
          description,
          category: 'other' as const,
          minutes: 60,
          labourPence: 6000 + i * 500,
          materialsPence: 500,
        })),
        depositPence: 0,
        by: OPERATOR_ACTOR,
      }),
    );
    const stored = (id: string) =>
      t.admin<{ id: string; description: string; category: string; subcategories: string[] }>(
        'select id, description, category, subcategories, labour_pence, materials_pence, adjustment_pence, minutes from quote_lines where quote_version_id = $1 order by position',
        [id],
      );
    const money = async (id: string) => {
      const view = (await withBusiness(t.db, business as never, (scope) => loadQuoteVersion(scope, id)))!;
      const priced = pricedLinesOfQuote(view.lines);
      const labour = priced.filter((p) => p.kind === 'labour').reduce((s, p) => s + p.grossPence, 0);
      // What the contractor is paid at the agreed 60% share, VAT inside the labour taken out, as the payout reads it.
      const split = payoutLines(priced);
      const contractorPay = handymanPayPence({
        labourPence: split.labourPence,
        vatPence: priced
          .filter((p) => p.kind === 'labour')
          .reduce((sum, p) => sum + vatWithin(p.grossPence, p.vatRateBps), 0),
        sharePercent: 60,
        receiptCostPence: 0,
      });
      return {
        totalPence: view.totalPence,
        contractorPay,
        contractorDeduction: cisDeduction({
          labourPence: contractorPay,
          cisInScope: jobWithinCis(priced),
          cisStatus: 'registered_net',
        }),
        priced,
        within: jobWithinCis(priced),
        deduction: cisDeduction({
          labourPence: labour,
          cisInScope: jobWithinCis(priced),
          cisStatus: 'registered_net',
        }),
      };
    };
    // Stands in for a version no cutover wrote: the database's own event guard is lifted for this one statement.
    const setPricing = async (id: string, json: string) => {
      await t.admin('set session_replication_role = replica');
      await t.admin('update quote_versions set pricing = $2::jsonb where id = $1', [id, json]);
      await t.admin('reset session_replication_role');
    };
    const before = await stored(quoted.versionId);
    const moneyBefore = await money(quoted.versionId);

    const files = new Map<string, string>();
    const run = async (extra: string[]) => {
      const out: string[] = [];
      const code = await runOperator(
        t.db,
        config,
        parseOperatorArgs([
          'lines-refile',
          '--business',
          config.businessId,
          '--decisions',
          'd.json',
          ...extra,
        ]),
        (line) => out.push(line),
        {
          client,
          readFile: async (path) => {
            const held = files.get(path);
            if (held === undefined) throw new Error('ENOENT');
            return held;
          },
          writeFile: async (path, text) => void files.set(path, text),
        },
      );
      return { code, text: out.join('\n') };
    };
    const preview = await run(['--limit', '25']);
    const afterPreview = await stored(quoted.versionId);
    const confirmed = await run(['--confirm']);
    const after = await stored(quoted.versionId);
    const moneyAfter = await money(quoted.versionId);
    files.clear();
    const secondPreview = await run(['--limit', '25']);
    const secondConfirm = await run(['--confirm']);
    const afterTwice = await stored(quoted.versionId);
    const events = await t.admin<{ n: number }>(
      `select count(*)::int as n from events where type = 'quote.line_refiled' and subject_id = any($1)`,
      [before.map((l) => l.id)],
    );
    note('refile', {
      preview: preview.text,
      confirmed: confirmed.text,
      secondPreview: secondPreview.text,
      secondConfirm: secondConfirm.text,
      before: before.map((l) => [l.description, l.category]),
      after: after.map((l) => [l.description, l.category, l.subcategories]),
      moneyBefore,
      moneyAfter,
      events: events[0]!.n,
    });
    expect(preview.code).toBe(0);
    expect(afterPreview).toEqual(before);
    expect(confirmed.code).toBe(0);
    expect(repeatProblem(secondPreview.code, secondConfirm.code)).toBeNull();
    expect(moneyAfter).toEqual(moneyBefore);
    expect(afterTwice).toEqual(after);
    expect(events[0]!.n).toBe(after.filter((l, i) => l.category !== before[i]!.category).length);
    expect(after.find((l) => /boiler/i.test(l.description))!.category).toBe('other');
    const shower = after.find((l) => /shower/i.test(l.description))!;
    expect(shower.subcategories).toEqual(expect.arrayContaining(['shower_screens', 'sockets_switches']));

    // A model-written flag on an ordinary plumbing line is not trusted: the version the cutover did not
    // write has the flag taken off, so plumbing keeps its own treatment.
    const plumbing = after.find((l) => /tap/i.test(l.description))!;
    expect(plumbing.category).toBe('plumbing_minor');
    await setPricing(quoted.versionId, '{}');
    const notCutover = await money(quoted.versionId);
    note('model-flag', { within: notCutover.within, categories: notCutover.priced.map((p) => p.category) });

    // Redrafts of the moved-over lines by a scripted model that renumbers them, run through the production
    // agent with the real prior-attempt reading of the stored version.
    await setPricing(quoted.versionId, '{"imported": true}');
    const lineKeys = await t.admin<{ line_key: string; description: string }>(
      'select line_key, description from quote_lines where quote_version_id = $1',
      [quoted.versionId],
    );
    const keyOf = (re: RegExp) => lineKeys.find((l) => re.test(l.description))!.line_key;
    const redraft = async (
      intake: { title: string; category?: string; subcategories?: string[] },
      answer: { category: string; subcategory: string },
      withdrawnKeys: string[] = [],
    ) => {
      const model = new FakeModelClient({
        specialist: () => ({
          lines: [
            {
              line_key: 'line_1',
              description: intake.title,
              hours: 1,
              category: answer.category,
              subcategory: answer.subcategory,
              materials: [],
              confidence: 0.9,
              assumptions: [],
              not_included: [],
            },
          ],
          open_questions: [],
          no_catalogue_match: [],
          explanation: intake.title,
        }),
      });
      const run = await runQuoteAgent(
        {
          brief: {},
          handyman,
          address: null,
          intakeLines: [{ lineKey: 'line_1', ...intake }],
          withdrawnKeys,
        },
        quoteAgentTools(
          t.db,
          business as never,
          { jobId, postcode: 'NG9 1AA', latitude: null, longitude: null, sourceVersionId: quoted.versionId },
          { now: NOW },
        ),
        model,
      );
      return (
        run.draft?.lines.map((l) => ({ category: l.category, subcategories: l.subcategories })) ?? run.error
      );
    };
    const mixed = await redraft(
      { title: 'Replace the electric shower in the bathroom' },
      { category: 'bathroom_fitting', subcategory: 'shower_screens' },
    );
    const withdrawn = await redraft(
      { title: 'Replace a socket outdoors' },
      { category: 'electrical_minor', subcategory: 'outdoor_electrics' },
      [keyOf(/socket/i)],
    );
    // A line filed before filing existed holds an empty list: the intake's own filing for the same work stands.
    await t.admin('set session_replication_role = replica');
    await t.admin(
      `update quote_lines set category = 'electrical_minor', subcategories = '{}' where quote_version_id = $1 and description ilike '%ceiling light%'`,
      [quoted.versionId],
    );
    await t.admin('reset session_replication_role');
    const emptyPrior = await redraft(
      {
        title: 'Replace one ceiling light fitting',
        category: 'electrical_minor',
        subcategories: ['light_fittings'],
      },
      { category: 'electrical_minor', subcategory: 'sockets_switches' },
    );
    note('redrafts', { mixed, withdrawn, emptyPrior });
    if (MODE === 'live') {
      expect(mixed).toEqual([
        {
          category: 'bathroom_fitting',
          subcategories: expect.arrayContaining(['shower_screens', 'sockets_switches']),
        },
      ]);
      expect(emptyPrior).toEqual([{ category: 'electrical_minor', subcategories: ['light_fittings'] }]);
      expect(withdrawn).toEqual([{ category: 'electrical_minor', subcategories: ['outdoor_electrics'] }]);
    }
  }, 900_000);
});
