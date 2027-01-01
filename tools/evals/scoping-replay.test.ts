/**
 * The scoping benchmark's replay (HAO-2000's frozen cases; the captain's words: "how can we design a
 * skill which would ensure that we scope the job efficiently without asking too many questions?").
 * Intent: each frozen case is played as an invented customer would write it, and the five measures
 * read what the desk did. Played here with scripted desks, no model, no spend.
 */
import { GATE_TAXONOMY } from '@handy-os/contracts';
import { gate } from '@handy-os/domain';
import { loadScopingBenchManifest, type BenchCase } from '@handy-os/evals';
import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  customerTurnsOf,
  loadAnswers,
  measuresOf,
  priorRunsOf,
  type CaseRun,
  type ReplayTurn,
} from './scoping-replay';

const manifest = loadScopingBenchManifest();
const answers = loadAnswers();

const requiredOf = (taxonomyCategory: string) =>
  GATE_TAXONOMY.categories.find((c) => c.id === taxonomyCategory)!.fields.filter((f) => !f.optional);

const byId = (id: string): BenchCase => manifest.cases.find((c) => c.id === id)!;

/** A brief holding every required input of the case's category, with one value each the gate accepts. */
function fullBrief(c: BenchCase, omit: string | null = null) {
  return {
    category: c.taxonomyCategory,
    fields: Object.fromEntries(
      requiredOf(c.taxonomyCategory)
        .filter((f) => f.key !== omit)
        .map((f) => [f.key, { value: f.values?.[0] ?? 'yes', confidence: 1, evidence: 1 }]),
    ),
    notes: {},
    questions: [],
  };
}

/** A desk that asks nothing and holds every input at the end of the case, with one question per omission. */
function desk(c: BenchCase): CaseRun {
  const complete = c.kind === 'complete';
  const turns: ReplayTurn[] = complete
    ? [{ reply: 'Thanks, I have what I need.', questions: 0, questionsAsked: 0, brief: fullBrief(c) }]
    : [
        { reply: 'Could you tell me more?', questions: 1, questionsAsked: 1, brief: fullBrief(c, c.omitted) },
        { reply: 'Thanks, I have what I need.', questions: 0, questionsAsked: 1, brief: fullBrief(c) },
      ];
  return { id: c.id, kind: c.kind, taxonomyCategory: c.taxonomyCategory, turns, error: null };
}

describe('the replay’s customer', () => {
  it('has invented words for every required input of the taxonomy', () => {
    const keys = new Set(GATE_TAXONOMY.categories.flatMap((c) => requiredOf(c.id).map((f) => f.key)));
    expect(keys.size).toBe(41);
    for (const key of keys) expect(answers.answers[key], key).toEqual(expect.any(String));
  });

  it('writes a complete case as one message with every input, and an omission as that message then its answer', () => {
    const complete = customerTurnsOf(byId('tap_replacement--complete'), answers);
    expect(complete).toHaveLength(1);
    for (const key of ['job_type', 'tap_type', 'under_sink_access']) {
      expect(complete[0]).toContain(answers.answers[key]!);
    }

    const omission = customerTurnsOf(byId('tap_replacement--omit-under_sink_access'), answers);
    expect(omission).toHaveLength(2);
    expect(omission[0]).not.toContain(answers.answers.under_sink_access!);
    expect(omission[1]).toBe(answers.answers.under_sink_access);
  });
});

describe('the five measures', () => {
  const runs = new Map(manifest.cases.map((c) => [c.id, desk(c)] as const));

  it('counts a desk that asks one question per omission and nothing else', () => {
    const m = measuresOf(manifest.cases, runs);
    expect(m.askCount.total).toBe(60);
    expect(m.askCount.cases).toBe(76);
    expect(m.askCount.mean).toBeCloseTo(60 / 76, 10);
  });

  // The gate's own verdict on each scripted full brief, read directly; odd_jobs keys its list per task,
  // which the scripted brief does not carry, so that case fails the gate and the count is not 16.
  const gatePasses = (c: BenchCase) =>
    gate(GATE_TAXONOMY, { ...fullBrief(c), questionsAsked: 0 }).verdict === 'pass';
  const completeCases = manifest.cases.filter((c) => c.kind === 'complete');

  it('counts a complete case as quote-first when its first turn asks nothing and passes the gate', () => {
    const m = measuresOf(manifest.cases, runs);
    const passing = completeCases.filter(gatePasses).length;
    expect(completeCases).toHaveLength(16);
    expect(m.automaticQuoteFirstShare).toEqual({ met: passing, of: 16, share: passing / 16 });
  });

  it('counts every omission as progress when the omitted input is held after the answer', () => {
    const m = measuresOf(manifest.cases, runs);
    expect(m.progress).toEqual({ met: 60, of: 60, share: 1 });
  });

  it('covers every required input of every case, with the denominator the taxonomy gives', () => {
    const m = measuresOf(manifest.cases, runs);
    const required = manifest.cases.reduce((n, c) => n + requiredOf(c.taxonomyCategory).length, 0);
    expect(m.scopeCoverage).toEqual({ captured: required, of: required, share: 1 });
  });

  it('does not count an input held below its confidence as captured', () => {
    const unsure = new Map(
      manifest.cases.map((c) => {
        const run = desk(c);
        const unsureBrief = (brief: ReplayTurn['brief']) => ({
          ...brief,
          fields: Object.fromEntries(
            Object.entries(brief.fields).map(([k, f]) => [k, { ...f, confidence: 0 }]),
          ),
        });
        return [
          c.id,
          { ...run, turns: run.turns.map((t) => ({ ...t, brief: unsureBrief(t.brief) })) },
        ] as const;
      }),
    );
    const m = measuresOf(manifest.cases, unsure);
    expect(m.scopeCoverage.captured).toBe(0);
    expect(m.progress).toEqual({ met: 0, of: 60, share: 0 });
  });

  it('keeps an errored case in every denominator and counts it as not met', () => {
    const broken = new Map(runs);
    broken.set('tap_replacement--complete', {
      ...desk(byId('tap_replacement--complete')),
      turns: [],
      error: 'the provider refused',
    });
    const m = measuresOf(manifest.cases, broken);
    const passing =
      completeCases.filter(gatePasses).length - (gatePasses(byId('tap_replacement--complete')) ? 1 : 0);
    expect(m.automaticQuoteFirstShare).toEqual({ met: passing, of: 16, share: passing / 16 });
    const required = manifest.cases.reduce((n, c) => n + requiredOf(c.taxonomyCategory).length, 0);
    expect(m.scopeCoverage.of).toBe(required);
    expect(m.scopeCoverage.captured).toBe(required - requiredOf('tap_replacement').length);
  });

  it('leaves side answers unread, since no frozen case carries a side question', () => {
    expect(measuresOf(manifest.cases, runs).sideAnswer).toBeNull();
  });
});

describe('resuming a partial replay', () => {
  // Intent (HAO-2010, the captain's yes on card-e3652210-1): a run that stopped at the spend cap plays only the rest,
  // and an errored case from the stopped run is played again rather than counted as done.
  it('keeps the finished cases and the spend they booked, and drops an errored case', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'scoping-resume-'));
    const file = path.join(dir, 'partial.json');
    const finished: CaseRun = {
      id: 'a',
      kind: 'complete',
      taxonomyCategory: 'shelving',
      turns: [],
      error: null,
    };
    const errored: CaseRun = {
      id: 'b',
      kind: 'complete',
      taxonomyCategory: 'shelving',
      turns: [],
      error: 'timeout',
    };
    writeFileSync(file, JSON.stringify({ spentPence: 303.5, runs: [finished, errored] }));
    const prior = priorRunsOf(file);
    expect([...prior.runs.keys()]).toEqual(['a']);
    expect(prior.spentPence).toBe(303.5);
  });
});
