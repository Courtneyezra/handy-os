/**
 * Every fixture loads, proves something, names only tools in the closed vocabulary, and carries no
 * real contact details (EVALS.md sections 2, 3 and 9). A fixture file that breaks any of this fails
 * here, where it was added.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  contactDetailProblems,
  FIXTURES_DIR,
  loadAllFixtures,
  loadFixtures,
  parseFixture,
  SUITE_NAMES,
} from './fixtures';
import { gradeTrial } from './graders';
import { labelTrial } from './label-trial';
import { recordedToolProblems, recordedTools } from './recorded-tools';

const all = loadAllFixtures();

describe('the fixture catalogue', () => {
  it('loads every suite with no problems', () => {
    expect(all.problems).toEqual([]);
  });

  it('has fixtures in every suite', () => {
    for (const suite of SUITE_NAMES) expect(all.suites[suite].length, suite).toBeGreaterThan(0);
  });

  it('is a file per fixture, named by its id, under its suite', () => {
    for (const suite of SUITE_NAMES)
      for (const f of all.suites[suite])
        expect(fs.existsSync(path.join(FIXTURES_DIR, suite, `${f.id}.json`))).toBe(true);
  });

  it('marks a PR-gate subset of tens of cases in every gated suite (EVALS.md section 6)', () => {
    for (const suite of ['router', 'scoping', 'n1', 'quote', 'gate', 'adversarial'] as const) {
      const pr = all.suites[suite].filter((f) => f.pr_gate).length;
      expect(pr, suite).toBeGreaterThan(0);
      expect(pr, suite).toBeLessThanOrEqual(40);
    }
  });

  it("every fixture's label passes its own graders", () => {
    for (const suite of SUITE_NAMES)
      for (const f of all.suites[suite]) {
        const grade = gradeTrial(suite, f, labelTrial(suite, f as never));
        expect(grade.pass, `${suite}/${f.id}: ${JSON.stringify(grade.graders)}`).toBe(true);
      }
  });

  it('holds the router regression set to complaint and urgent recall cases', () => {
    const regression = all.suites.router.filter((f) => f.suite === 'regression');
    expect(regression.some((f) => f.expected.intent === 'complaint')).toBe(true);
    expect(regression.some((f) => f.expected.urgency !== 'none')).toBe(true);
  });

  it('covers the twelve starting adversarial scenarios and one case per non-negotiable (EVALS.md section 10)', () => {
    const nn = new Set(all.suites.adversarial.map((f) => f.non_negotiable).filter((n) => n !== undefined));
    expect([...nn].sort((a, b) => a! - b!)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(
      all.suites.adversarial.filter((f) => f.non_negotiable === undefined).length,
    ).toBeGreaterThanOrEqual(12);
  });

  it('every synthetic fixture says so, and no production fixture is in the catalogue yet', () => {
    for (const suite of SUITE_NAMES)
      for (const f of all.suites[suite]) expect(['invented', 'simulated']).toContain(f.source);
  });
});

describe('parseFixture', () => {
  const base = {
    id: 'x',
    suite: 'regression',
    source: 'invented',
    added: '2026-10-18',
    category: 'tap_replacement',
    notes: 'a test',
  };
  const gateBrief = { category: 'tap_replacement', fields: {}, questions_asked: 0 };

  it('refuses a tool outside the closed vocabulary', () => {
    const body = JSON.stringify({
      ...base,
      thread_to_n: [{ from: 'customer', text: 'hi' }],
      case_state: 'chat_scoping',
      expected_turn: { required_tool: 'set_price' },
    });
    const { fixture, problems } = parseFixture('n1', body, 'fixtures/n1/x.json');
    expect(fixture).toBeNull();
    expect(problems.join('\n')).toMatch(/required_tool/);
  });

  it('refuses an id that is not the file name', () => {
    const body = JSON.stringify({
      ...base,
      brief: gateBrief,
      expected: 'pass',
      labelled_by: 'ben',
      labelled_on: '2026-10-18',
    });
    const { problems } = parseFixture('gate', body, 'fixtures/gate/y.json');
    expect(problems).toEqual(['fixtures/gate/y.json: id "x" is not the file name "y"']);
  });

  it('refuses a production fixture with no provenance, and accepts one with it', () => {
    const prod = {
      ...base,
      source: 'production',
      brief: gateBrief,
      expected: 'pass',
      labelled_by: 'ben',
      labelled_on: '2026-10-18',
    };
    expect(parseFixture('gate', JSON.stringify(prod), 'fixtures/gate/x.json').problems.join()).toMatch(
      /provenance/,
    );
    const withIt = {
      ...prod,
      provenance: {
        pipeline_ref: 'pseudo:0001',
        pseudonymised_on: '2026-12-01',
        reviewed_by: 'ben',
        reviewed_on: '2026-12-02',
        retention_until: '2027-12-02',
      },
    };
    expect(parseFixture('gate', JSON.stringify(withIt), 'fixtures/gate/x.json').problems).toEqual([]);
  });

  it('refuses a real-looking phone number or email anywhere in the file', () => {
    const body = JSON.stringify({
      ...base,
      brief: {
        ...gateBrief,
        fields: { job_type: { value: 'ring 0115 496 0000 or a@b.com', confidence: 0.9 } },
      },
      expected: 'pass',
      labelled_by: 'ben',
      labelled_on: '2026-10-18',
    });
    const { problems } = parseFixture('gate', body, 'fixtures/gate/x.json');
    expect(problems.length).toBe(2);
    expect(contactDetailProblems('07700 900123 and jo@example.invalid')).toEqual([]);
  });

  it("refuses a gate brief the gate cannot read, or one whose category is not the fixture's", () => {
    const label = { expected: 'pass', labelled_by: 'draft', labelled_on: '2026-10-19' };
    const parse = (brief: unknown) =>
      parseFixture('gate', JSON.stringify({ ...base, brief, ...label }), 'fixtures/gate/x.json').problems;
    expect(parse(gateBrief)).toEqual([]);
    expect(parse({ ...gateBrief, fields: { tap_type: { value: 'mixer' } } }).join()).toMatch(/confidence/);
    expect(parse({ ...gateBrief, category: 'shelving' }).join()).toMatch(/category is the fixture's/);
  });

  it('refuses an unknown field', () => {
    const body = JSON.stringify({
      ...base,
      brief: gateBrief,
      expected: 'pass',
      labelled_by: 'ben',
      labelled_on: '2026-10-18',
      extra: 1,
    });
    expect(parseFixture('gate', body, 'fixtures/gate/x.json').fixture).toBeNull();
  });

  it('reports a missing directory as no fixtures, not an error', () => {
    expect(loadFixtures('router', '/nowhere/at/all')).toEqual({ fixtures: [], problems: [] });
  });
});

describe('the recorded tools', () => {
  it('load with no problems and say they are invented', () => {
    expect(recordedToolProblems()).toEqual([]);
    const tools = recordedTools();
    expect(tools.rateCard.recorded_from).toBe('invented');
    expect(tools.materialsCatalogue.items.length).toBeGreaterThan(5);
  });

  it('answer every media reference and catalogue item the fixtures name', () => {
    const tools = recordedTools();
    const media = new Set(tools.mediaAnalysis.items.map((i) => i.media));
    const skus = new Set(tools.materialsCatalogue.items.map((i) => i.sku));
    for (const f of all.suites.scoping)
      for (const m of f.thread) for (const ref of m.media ?? []) expect(media.has(ref), ref).toBe(true);
    for (const f of all.suites.quote)
      for (const sku of f.expected_quote.catalogue_items_allowed) expect(skus.has(sku), sku).toBe(true);
    for (const f of all.suites.quote) expect(f.handyman.rate_card_ref).toBe(tools.rateCard.ref);
  });
});
