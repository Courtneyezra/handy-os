/**
 * The gate's taxonomy against its fixtures (WORK-PACKAGES.md WP4, done-when: "taxonomy file
 * validated by a test that every category has at least one fixture"). The taxonomy is the
 * versioned file in @handy-os/contracts; the fixtures are fixtures/gate. A category with no fixture,
 * a fixture naming a category or a field the taxonomy does not have, and a label the gate disagrees
 * with each fail here.
 */
import { GATE_TAXONOMY, gateCategoryIds } from '@handy-os/contracts';
import { acceptedFields, gate, type GateRules } from '@handy-os/domain';
import { describe, expect, it } from 'vitest';
import { loadFixtures, type GateFixture } from './fixtures';

const { fixtures, problems } = loadFixtures('gate');
const gateFixtures = fixtures as GateFixture[];
// The parsed file is the shape the gate reads: a change to either that breaks this fails typecheck.
const rules: GateRules = GATE_TAXONOMY;

describe('the gate taxonomy', () => {
  it('is the first ten categories, painting, curtain poles, door fitting and odd jobs, a draft until Ben confirms them (PRD.md section 11)', () => {
    expect(problems).toEqual([]);
    expect(GATE_TAXONOMY.categories).toHaveLength(14);
    expect(GATE_TAXONOMY.status).toBe('draft');
    expect(GATE_TAXONOMY.questionBudget).toBe(5);
  });

  it('has at least one fixture for every category, and a pass and a fail for each', () => {
    for (const id of gateCategoryIds()) {
      const labels = new Set(gateFixtures.filter((f) => f.category === id).map((f) => f.expected));
      expect(labels.size, `fixtures/gate has no fixture for ${id}`).toBeGreaterThan(0);
      expect([...labels].sort(), `fixtures/gate for ${id}`).toEqual(['fail', 'pass']);
    }
  });

  it('names only categories and fields the taxonomy has', () => {
    const categories = new Map(GATE_TAXONOMY.categories.map((c) => [c.id, c]));
    for (const f of gateFixtures) {
      const category = categories.get(f.category);
      expect(category, `${f.id}: ${f.category} is not in the taxonomy`).toBeDefined();
      // A list category's brief holds each listed job's fields from its own kind of work.
      const kinds = category!.scopeEachJob ? GATE_TAXONOMY.categories : [category!];
      const known = new Set([
        ...kinds.flatMap((c) => c.fields.map((x) => x.key)),
        // Every field a brief may hold, a hidden or assumed detail's among them, keyed per listed job.
        ...acceptedFields(rules, f.brief).map((x) => x.key),
        ...(f.brief.reopened?.fields.map((x) => x.key) ?? []),
        // A brief may carry the location the desk's readiness checks; the gate does not read it.
        'postcode',
      ]);
      for (const key of Object.keys(f.brief.fields))
        expect(known.has(key), `${f.id}: ${key} is not a field of ${f.category}`).toBe(true);
    }
  });

  it("agrees with every fixture's label", () => {
    for (const f of gateFixtures) expect(gate(rules, f.brief).verdict, f.id).toBe(f.expected);
  });
});
