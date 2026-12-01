/**
 * The gate's taxonomy against its fixtures (WORK-PACKAGES.md WP4, done-when: "taxonomy file
 * validated by a test that every category has at least one fixture"). The taxonomy is the
 * versioned file in @handy-os/contracts; the fixtures are fixtures/gate. A category with no fixture,
 * a fixture naming a category or a field the taxonomy does not have, and a label the gate disagrees
 * with each fail here.
 */
import { GATE_OPEN_VALUES, GATE_TAXONOMY, gateCategoryIds } from '@handy-os/contracts';
import { acceptedFields, gate, jobFieldKey, listedJobs, listedValue, type GateRules } from '@handy-os/domain';
import { describe, expect, it } from 'vitest';
import { loadFixtures, type GateFixture } from './fixtures';

const { fixtures, problems } = loadFixtures('gate');
const gateFixtures = fixtures as GateFixture[];
// The parsed file is the shape the gate reads: a change to either that breaks this fails typecheck.
const rules: GateRules = GATE_TAXONOMY;

describe('the gate taxonomy', () => {
  it('is the first ten categories, painting, curtain poles, door fitting, odd jobs, garden buildings and carpentry and joinery, a draft until Ben confirms them (PRD.md section 11)', () => {
    expect(problems).toEqual([]);
    expect(GATE_TAXONOMY.categories).toHaveLength(16);
    expect(GATE_TAXONOMY.status).toBe('draft');
    expect(GATE_TAXONOMY.questionBudget).toBe(5);
  });

  // The founder's quote review of 28 Nov 2026: "plasterboard, brick or block" was too much to ask a
  // customer, who can say solid or plasterboard.
  it.each(['tv_mounting', 'shelving'])(
    'asks about the wall for %s in words a customer can answer',
    (category) => {
      const brief = { category, fields: {} };
      const asked = gate(rules, { ...brief, questionsAsked: 0 }).missing;
      expect(asked.find((field) => field.key === 'wall_type')?.label).toBe('Solid wall or plasterboard');
      const wall = GATE_TAXONOMY.categories
        .find((c) => c.id === category)!
        .fields.find((field) => field.key === 'wall_type')!;
      expect(wall.values).toEqual(['solid wall', 'plasterboard', ...GATE_OPEN_VALUES]);
      expect(['brick', 'Breeze', 'blockwork'].map((said) => listedValue(wall, said))).toEqual([
        'solid wall',
        'Breeze',
        'solid wall',
      ]);
    },
  );

  // The founder's quote review of 28 Nov 2026: a shed was quoted without asking whether the slab base
  // was level and big enough.
  it.each([
    ['garden_building', 'put up a shed'],
    ['odd_jobs', 'assemble a garden shed; hang a door'],
  ])('asks whether the base is ready for a shed listed under %s', (category, jobs) => {
    const { missing } = gate(rules, {
      category,
      fields: { job_type: { value: jobs, confidence: 1 } },
      questionsAsked: 0,
    });
    expect(missing.map((field) => field.label)).toContainEqual(
      expect.stringContaining('Whether the base is level and big enough'),
    );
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

  describe('assembly actions before object matches', () => {
    for (const action of ['assemble', 'put together', 'flat pack', 'flat-pack']) {
      for (const object of ['tv stand', 'shelves']) {
        for (const suffix of ['', '; hang picture']) {
          const job = `${action} ${object}`;
          const jobType = `${job}${suffix}`;
          it(`scopes ${jobType} as furniture assembly`, () => {
            const brief = {
              category: 'odd_jobs',
              fields: { job_type: { value: jobType, confidence: 0.95 } },
              questionsAsked: 0,
            };
            expect(listedJobs(rules, brief.category, jobType).map((j) => j.category?.id)).toEqual(
              suffix ? ['flat_pack', undefined] : ['flat_pack'],
            );
            const assemblyField = jobFieldKey('item_type', job);
            const missing = gate(rules, brief).missing.map((f) => f.key);
            expect(missing).toContain(assemblyField);
            expect(missing).not.toContain(jobFieldKey('tv_size_in', job));
            expect(missing).not.toContain(jobFieldKey('wall_type', job));
            const accepted = acceptedFields(rules, brief).map((f) => f.key);
            expect(accepted).not.toContain(jobFieldKey('tv_size_in', job));
            expect(accepted).not.toContain(jobFieldKey('wall_type', job));
            expect(
              gate(rules, {
                ...brief,
                fields: {
                  ...brief.fields,
                  [assemblyField]: { value: 'Example Furniture model A', confidence: 0.95 },
                },
              }).missing.map((f) => f.key),
            ).not.toContain(assemblyField);
          });
        }
      }
    }

    for (const [job, category, fields] of [
      ['build fence', 'fence_repair', ['panel_count', 'panel_height_ft']],
      ['build decking', 'decking', ['board_count']],
    ] as const) {
      for (const suffix of ['', '; hang picture']) {
        it(`keeps the construction kind and fields for ${job}${suffix}`, () => {
          const brief = {
            category: 'odd_jobs',
            fields: { job_type: { value: `${job}${suffix}`, confidence: 0.95 } },
            questionsAsked: 0,
          };
          expect(listedJobs(rules, brief.category, brief.fields.job_type.value)[0]?.category?.id).toBe(
            category,
          );
          const missing = gate(rules, brief).missing.map((f) => f.key);
          const accepted = acceptedFields(rules, brief).map((f) => f.key);
          for (const field of fields) {
            expect(missing).toContain(jobFieldKey(field, job));
            expect(accepted).toContain(jobFieldKey(field, job));
          }
          expect(missing).not.toContain(jobFieldKey('item_type', job));
          expect(accepted).not.toContain(jobFieldKey('item_type', job));
        });
      }
    }

    // The founder's pricing decisions of November 2026: floorboard work is not an odd job.
    it.each([
      ['refit floorboards', 'carpentry_joinery', ['work_size']],
      ['replace the skirting', 'carpentry_joinery', ['work_size']],
    ])('scopes %s on a list as carpentry and joinery', (job, category, fields) => {
      const brief = {
        category: 'odd_jobs',
        fields: { job_type: { value: `${job}; hang picture`, confidence: 0.95 } },
        questionsAsked: 0,
      };
      expect(listedJobs(rules, brief.category, brief.fields.job_type.value)[0]?.category?.id).toBe(category);
      const missing = gate(rules, brief).missing.map((f) => f.key);
      for (const field of fields) expect(missing).toContain(jobFieldKey(field, job));
    });

    // The signed journey old-stop-new-enquiry: one question about boxed-in pipework, then the price.
    it('leaves boxing in pipework as a job of no kind', () => {
      const job = 'box in exposed bathroom pipework';
      const brief = {
        category: 'odd_jobs',
        fields: { job_type: { value: job, confidence: 0.95 } },
        questionsAsked: 0,
      };
      expect(listedJobs(rules, brief.category, job)[0]?.category).toBeNull();
      const missing = gate(rules, brief).missing.map((f) => f.key);
      expect(missing).toContain(jobFieldKey('job_details', job));
      expect(missing).not.toContain(jobFieldKey('work_size', job));
    });

    it.each([
      ['Mount my TV', 'tv_mounting', ['tv_size_in', 'wall_type']],
      ['put up shelves', 'shelving', ['shelf_count', 'wall_type']],
    ])('keeps the mounting fields for %s', (job, category, fields) => {
      const brief = {
        category: 'odd_jobs',
        fields: { job_type: { value: `${job}; hang picture`, confidence: 0.95 } },
        questionsAsked: 0,
      };
      expect(listedJobs(rules, brief.category, brief.fields.job_type.value)[0]?.category?.id).toBe(category);
      const missing = gate(rules, brief).missing.map((f) => f.key);
      for (const field of fields) expect(missing).toContain(jobFieldKey(field, job));
      expect(missing).not.toContain(jobFieldKey('item_type', job));
    });
  });
});
