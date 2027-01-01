/**
 * The scoping benchmark's frozen case set (HAO-1988, part scoping-bench; the captain's words: "how
 * can we design a skill which would ensure that we scope the job efficiently without asking too
 * many questions?"). Acceptance 1 to 3 of that part: a complete case and one omission per required
 * input, labelled from declared sources; mixed, stale, unsupported and pending cases named; a
 * baseline that records no number it did not measure.
 */
import { GATE_TAXONOMY, JOB_CATEGORIES } from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { buildScopingBench, loadScopingBenchManifest } from './scoping-bench';

const manifest = loadScopingBenchManifest();

describe('the scoping benchmark', () => {
  it('is what its sources give now: the committed file is not edited by hand (pnpm evals:scoping-bench)', () => {
    expect(manifest).toEqual(buildScopingBench());
  });

  it('pairs one complete case with one omission per required input of each taxonomy category', () => {
    for (const category of GATE_TAXONOMY.categories) {
      const required = category.fields.filter((f) => !f.optional).map((f) => f.key);
      const mine = manifest.cases.filter((c) => c.taxonomyCategory === category.id);
      const complete = mine.filter((c) => c.kind === 'complete');
      expect(complete).toHaveLength(1);
      expect(complete[0]!.route).toBe('quote');
      expect(complete[0]!.supplied).toEqual(required);
      expect(mine.filter((c) => c.kind === 'omission').map((c) => c.omitted)).toEqual(required);
    }
  });

  it('asks for exactly the omitted input, with the taxonomy’s own words, and supplies the rest', () => {
    const tap = manifest.cases.find((c) => c.id === 'tap_replacement--omit-under_sink_access')!;
    expect(tap).toMatchObject({
      priceCategory: 'plumbing_minor',
      route: 'ask',
      nextQuestion: { field: 'under_sink_access', label: 'Clear access under the sink' },
      answerOrder: ['under_sink_access'],
      supplied: ['job_type', 'tap_type'],
      expectedEvidence: { job_type: 'answer', tap_type: 'photo', under_sink_access: 'answer' },
    });
    expect(manifest.cases.every((c) => c.omitted === null || !c.supplied.includes(c.omitted))).toBe(true);
    expect(new Set(manifest.cases.map((c) => c.id)).size).toBe(manifest.cases.length);
  });

  it('names every price category as covered or unestablished, and records that 29 are not found', () => {
    expect(manifest.priceCategories.map((p) => p.id)).toEqual([...JOB_CATEGORIES]);
    expect(
      manifest.priceCategories.filter((p) => p.coverage === 'unestablished').every((p) => p.reason),
    ).toBe(true);
    expect(manifest.priceCategories.find((p) => p.id === 'tiling')?.coverage).toBe('unestablished');
    expect(manifest.priceCategories.find((p) => p.id === 'plumbing_minor')?.coverage).toBe('covered');
    expect(manifest.requestedPriceCategoryCount).toBe(29);
    expect(manifest.foundPriceCategoryCount).toBe(28);
    expect(manifest.unestablished.map((u) => u.what)).toContain('the 29th price category');
  });

  it('points at journeys that exist, with pending read from the file and not typed', () => {
    const { mixed, stale, unsupported, pending } = manifest.journeyRefs;
    expect([...mixed, ...stale, ...unsupported].length).toBeGreaterThan(0);
    expect(pending.every((r) => r.pending)).toBe(true);
    expect(pending.map((r) => r.id)).toContain('yes-please-ring-me');
    expect(stale.find((r) => r.id === 'goes-quiet-then-returns')?.pending).toBe(true);
    expect(mixed.find((r) => r.id === 'two-small-jobs-one-visit')?.pending).toBe(false);
  });

  it('records no baseline number: the replay has not run, and a number here would be an estimate', () => {
    expect(manifest.baseline.status).toBe('missing');
    expect(Object.values(manifest.baseline.metrics).every((v) => v === null)).toBe(true);
    expect(Object.keys(manifest.baseline.metrics)).toEqual([
      'askCount',
      'automaticQuoteFirstShare',
      'scopeCoverage',
      'sideAnswer',
      'progress',
    ]);
  });
});
