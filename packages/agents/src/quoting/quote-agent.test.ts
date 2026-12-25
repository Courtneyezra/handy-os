/**
 * The quote agent (WP5) with a scripted model and in-memory tools: the tools are read in the
 * closed vocabulary, the model is shown no money, an invented catalogue item never reaches the draft,
 * the Flex dates are the slot tool's days, and a redraft keeps the prior attempt's line keys.
 */
import { describe, expect, it } from 'vitest';
import { JOB_CATEGORIES, type JobCategory } from '@handy-os/contracts';
import { DEFAULT_PRICE_FACTORS, NO_FACTOR_INPUTS, jobFieldKey } from '@handy-os/domain';
import { FakeModelClient } from '../models/clients';
import {
  assumeReopeningQuestions,
  settleAssumedQuestions,
  reopensGate,
  previewQuotePrice,
  settleDraft,
  runQuoteAgent,
  PRICE_BOTH_MARK,
  type PriorAttempt,
  type QuoteAgentOutput,
  type QuoteAgentTools,
} from './quote-agent';

function tools(prior: PriorAttempt | null = null): QuoteAgentTools {
  return {
    rate_card: async () => ({
      ref: 'ratecard:invented-v1',
      hourlyPence: 4500,
      minimumChargePence: 6000,
      materialsMarkupBps: 1500,
    }),
    materials_catalogue: async () => [
      { ref: 'sku:mixer-tap-chrome', name: 'Kitchen mixer tap, chrome', unit: 'item', unitCostPence: 5500 },
      {
        ref: 'sku:flexi-tap-connector-pair',
        name: 'Flexible tap connectors, pair',
        unit: 'item',
        unitCostPence: 900,
      },
      { ref: 'sku:isolation-valve-15mm', name: 'Isolation valve, 15mm', unit: 'item', unitCostPence: 350 },
    ],
    materials_search: async () => [],
    similar_past_quotes: async () => [
      {
        ref: 'quote:invented-tap-a',
        category: 'tap_replacement',
        lines: [{ description: 'Swap mixer tap', hours: 1.5, materials: ['mixer tap'] }],
      },
    ],
    prior_attempt: async () => prior,
    suggest_slots: async (_handyman, _address, tier) => ({
      tier,
      days: [{ date: tier === 'pick_a_day' ? '2026-11-09' : '2026-11-10', routeReason: `${tier} reason` }],
    }),
  };
}

const ANSWER: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Replace kitchen mixer tap',
      hours: 1.4,
      materials: [
        { ref: 'sku:mixer-tap-chrome', quantity: 1 },
        { ref: 'sku:flexi-tap-connector-pair', quantity: 1 },
        { ref: 'sku:made-up-tap-washer', quantity: 2 },
      ],
      confidence: 0.85,
      category: 'plumbing_minor',
      not_included: [],
      assumptions: ['Isolation valves work'],
    },
  ],
  open_questions: [
    { question: 'Is there an isolation valve under the sink?', impact: 'high', field: 'isolation_valve' },
  ],
  no_catalogue_match: [{ line: 'Replace kitchen mixer tap', material: 'tap washer' }],
  explanation: 'We will swap your kitchen mixer tap for a new chrome one.',
};

describe('the quote agent', () => {
  it('settles an unrecognised model category to other, while a valid intake category wins', async () => {
    for (const intakeLines of [[], [{ lineKey: 'intake-1', title: 'Patch wall', category: 'plastering' }]]) {
      const run = await runQuoteAgent(
        { brief: {}, handyman: 'party:h', address: null, intakeLines },
        tools(),
        new FakeModelClient({
          specialist: () => ({
            ...ANSWER,
            lines: [{ ...ANSWER.lines[0]!, line_key: 'intake-1', category: 'plaster_repair' }],
          }),
        }),
      );
      expect(run.error).toBeUndefined();
      expect(run.draft!.lines[0]!.category).toBe(intakeLines.length ? 'plastering' : 'other');
    }
  });

  // A redraft that put new work on the first line and renumbered the rest gave each line its
  // neighbour's category, so it went to the wrong handymen at the wrong rate (three quotes,
  // 18 Nov to 9 Dec 2026).
  it('keeps each line’s own category when a redraft renumbers the lines', () => {
    const quoted = (lineKey: string, description: string, category: JobCategory) => ({
      lineKey,
      description,
      category,
      hours: 2,
      materials: [],
    });
    const redrafted = (line_key: string | null, description: string, category: string) => ({
      ...ANSWER.lines[0]!,
      line_key,
      description,
      category,
      materials: [],
    });
    const settled = settleDraft(
      {
        ...ANSWER,
        lines: [
          redrafted('line-1', 'Replace the bathroom ceiling light', 'electrical_minor'),
          redrafted('line-2', 'Paint the bedroom ceiling', 'painting'),
          redrafted(null, 'Lay laminate flooring in the hallway', 'flooring'),
          // The same work described further keeps the category it was quoted in.
          redrafted('line-3', 'Re-hang the side garden gate.', 'carpentry'),
        ],
      },
      [],
      {
        versionNo: 1,
        lines: [
          quoted('line-1', 'Paint the bedroom ceiling', 'painting'),
          quoted('line-2', 'Lay laminate flooring in the hallway', 'flooring'),
          quoted('line-3', 'Re-hang the garden gate', 'fencing'),
        ],
        openQuestions: [],
        clarification: null,
      },
    );
    expect(settled.lines.map((line) => [line.description, line.category])).toEqual([
      ['Replace the bathroom ceiling light', 'electrical_minor'],
      ['Paint the bedroom ceiling', 'painting'],
      ['Lay laminate flooring in the hallway', 'flooring'],
      ['Re-hang the side garden gate.', 'fencing'],
    ]);
  });

  // The AI files each line to a sub-category of its category; matching will read it to decide who is offered the line.
  it('files a line to the sub-category the model names, and drops one outside its category', () => {
    const answer = (subcategory: string | null, category = 'electrical_minor') => ({
      ...ANSWER,
      lines: [
        {
          ...ANSWER.lines[0]!,
          line_key: null,
          description: 'Replace one ceiling light fitting',
          category,
          subcategory,
          materials: [],
        },
      ],
    });
    const filed = (output: ReturnType<typeof answer>) =>
      settleDraft(output, [], null).lines.map((line) => [line.category, line.subcategories]);
    expect(filed(answer('light_fittings'))).toEqual([['electrical_minor', ['light_fittings']]]);
    // A plumbing sub-category on an electrical line is not electrical work: the line falls back to its whole category.
    expect(filed(answer('taps'))).toEqual([['electrical_minor', []]]);
    expect(filed(answer('not_a_sub_category'))).toEqual([['electrical_minor', []]]);
    expect(filed(answer(null))).toEqual([['electrical_minor', []]]);
  });

  it('carries a line’s sub-categories to a redraft only while it is still that work', () => {
    const quoted = {
      lineKey: 'line-1',
      description: 'Replace one ceiling light fitting',
      category: 'electrical_minor' as const,
      subcategories: ['light_fittings'],
      hours: 1,
      materials: [],
    };
    const redrafted = (description: string, category: string | null, subcategory: string | null = null) =>
      settleDraft(
        {
          ...ANSWER,
          lines: [
            {
              ...ANSWER.lines[0]!,
              line_key: 'line-1',
              description,
              category,
              subcategory,
              materials: [],
            },
          ],
        },
        [],
        { versionNo: 1, lines: [quoted], openQuestions: [], clarification: null },
      ).lines[0]!;
    expect(
      redrafted('Replace one ceiling light fitting in the hall', 'electrical_minor').subcategories,
    ).toEqual(['light_fittings']);
    // The same work keeps the skill it was filed to, whatever valid sibling the model now offers.
    expect(
      redrafted('Replace one ceiling light fitting in the hall', 'electrical_minor', 'sockets_switches')
        .subcategories,
    ).toEqual(['light_fittings']);
    // A moved-over line keeps every skill it held, across trades, while it is still that work.
    const mixed = settleDraft(
      {
        ...ANSWER,
        lines: [
          {
            ...ANSWER.lines[0]!,
            line_key: 'line-1',
            description: 'Fit an electric shower over the bath',
            category: 'bathroom_fitting',
            subcategory: 'shower_screens',
            materials: [],
          },
        ],
      },
      [],
      {
        versionNo: 1,
        lines: [
          {
            ...quoted,
            description: 'Fit an electric shower over the bath',
            category: 'bathroom_fitting' as const,
            subcategories: ['shower_screens', 'sockets_switches'],
          },
        ],
        openQuestions: [],
        clarification: null,
      },
    ).lines[0]!;
    expect(mixed.subcategories).toEqual(['shower_screens', 'sockets_switches']);
    // A different job on a reused key with no category named inherits no skill from the old line.
    expect(redrafted('Fit a glass shower screen on the bath', null).subcategories).toEqual([]);
    // New work on a reused key is another job: it keeps nothing of the old line.
    const other = redrafted('Fit a glass shower screen on the bath', 'bathroom_fitting');
    expect([other.category, other.subcategories]).toEqual(['bathroom_fitting', []]);
  });

  it('keeps a moved-over line’s several trades only while its category stands, not after a correction', () => {
    const prior = (category: 'electrical_minor' | 'bathroom_fitting', subcategories: string[]) => ({
      versionNo: 1,
      lines: [
        {
          lineKey: 'line-1',
          description: 'Replace smoke alarm',
          category,
          subcategories,
          hours: 1,
          materials: [],
        },
      ],
      openQuestions: [],
      clarification: null,
    });
    const redraft = (answered: string | null, subcategory: string | null) =>
      settleDraft(
        {
          ...ANSWER,
          lines: [
            {
              ...ANSWER.lines[0]!,
              line_key: 'line-1',
              description: 'Replace the battery smoke alarm',
              category: answered,
              subcategory,
              materials: [],
            },
          ],
        },
        [],
        prior('electrical_minor', ['mains_alarms_doorbells']),
      ).lines[0]!;
    // The words now name a battery alarm, which is no longer electrical work: the mains skill goes with the old category.
    const corrected = redraft('general_fixing', 'hooks_rails');
    expect([corrected.category, corrected.subcategories]).toEqual(['general_fixing', ['hooks_rails']]);
  });

  it('gives a one-line TV mount the skills of the cable work the intake listed beside it', () => {
    const settled = settleDraft(
      {
        ...ANSWER,
        lines: [
          {
            ...ANSWER.lines[0]!,
            line_key: 'intake-1',
            description: 'Wall mount 55in TV and hide the cables',
            category: 'tv_mounting',
            subcategory: 'tv_bracket',
            materials: [],
          },
        ],
      },
      [],
      null,
      [
        {
          lineKey: 'intake-1',
          title: 'Wall mount 55in TV',
          category: 'tv_mounting',
          subcategories: ['tv_bracket'],
        },
        {
          lineKey: 'intake-2',
          title: 'Hide the TV cables in trunking',
          category: 'tv_mounting',
          subcategories: ['tv_cables'],
        },
      ],
    );
    expect(settled.lines).toHaveLength(1);
    expect(settled.lines[0]!.subcategories).toEqual(['tv_bracket', 'tv_cables']);
  });

  it('gives a one-line TV mount the skills of the mount and cable work whichever key the mount took', () => {
    const intake = [
      {
        lineKey: 'intake-1',
        title: 'Wall mount 55in TV',
        category: 'tv_mounting',
        subcategories: ['tv_bracket'],
      },
      {
        lineKey: 'intake-2',
        title: 'Hide the TV cables in trunking',
        category: 'tv_mounting',
        subcategories: ['tv_cables'],
      },
    ];
    const settled = settleDraft(
      {
        ...ANSWER,
        lines: [
          {
            ...ANSWER.lines[0]!,
            line_key: 'intake-2',
            description: 'Wall mount 55in TV and hide the TV cables in trunking',
            category: 'tv_mounting',
            subcategory: null,
            materials: [],
          },
        ],
      },
      [],
      null,
      intake,
    );
    expect(settled.lines).toHaveLength(1);
    expect(settled.lines[0]!.subcategories).toEqual(['tv_cables', 'tv_bracket']);
  });

  it('leaves a gas line’s parts off every other line and refuses a draft of gas work alone', async () => {
    const gasLine = {
      ...ANSWER.lines[0]!,
      line_key: null,
      description: 'Service the gas boiler',
      category: null,
      subcategory: null,
      materials: [],
    };
    const tap = { ...gasLine, description: 'Replace a kitchen tap', category: 'plumbing_minor' };
    const settled = settleDraft(
      {
        ...ANSWER,
        lines: [tap, gasLine],
        no_catalogue_match: [
          {
            line: 'Replace a kitchen tap',
            material: 'tap washer',
            quantity: 1,
            estimated_unit_cost_pence: 100,
          },
          {
            line: 'Service the gas boiler',
            material: 'boiler pump',
            quantity: 1,
            estimated_unit_cost_pence: 9000,
          },
        ],
      },
      [],
      null,
    );
    expect(settled.lines).toHaveLength(1);
    expect(settled.lines[0]!.allowances.map((a) => a.name)).toEqual(['tap washer']);

    const slots: string[] = [];
    const run = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null },
      {
        ...tools(),
        suggest_slots: async (_h, _a, tier) => {
          slots.push(tier);
          return { tier, days: [] };
        },
      },
      new FakeModelClient({ specialist: () => ({ ...ANSWER, lines: [gasLine], no_catalogue_match: [] }) }),
    );
    expect(run.draft).toBeNull();
    expect(run.error).toMatch(/gas work only/);
    expect(slots).toEqual([]);
  });

  const priorLine = (over: Record<string, unknown>) => ({
    lineKey: 'imported-0',
    description: 'Replace the electric shower',
    category: 'bathroom_fitting' as const,
    hours: 2,
    materials: [],
    ...over,
  });
  const prior = (...lines: ReturnType<typeof priorLine>[]) => ({
    versionNo: 1,
    lines,
    openQuestions: [],
    clarification: null,
  });
  const showerAnswer = (description: string, lineKey: string | null = null) => ({
    ...ANSWER,
    lines: [
      {
        ...ANSWER.lines[0]!,
        line_key: lineKey,
        description,
        category: 'bathroom_fitting',
        subcategory: 'shower_screens',
        materials: [],
      },
    ],
  });

  it('gives work the model renumbered its own earlier filing, when no other line has those words', () => {
    const mixed = ['shower_screens', 'sockets_switches'];
    const renumbered = settleDraft(
      showerAnswer('Replace the electric shower in the bathroom'),
      [],
      prior(priorLine({ subcategories: mixed })),
    );
    expect(renumbered.lines[0]!.subcategories).toEqual(mixed);
    // Two earlier lines with the same words leave no one to take the filing from.
    const twice = settleDraft(
      showerAnswer('Replace the electric shower in the bathroom'),
      [],
      prior(
        priorLine({ subcategories: mixed }),
        priorLine({ lineKey: 'imported-1', subcategories: ['shower_screens', 'plumbing_misc'] }),
      ),
    );
    expect(twice.lines[0]!.subcategories).toEqual(['shower_screens']);
    // Changed work is filed afresh.
    const changed = settleDraft(
      showerAnswer('Replace the bath panel'),
      [],
      prior(priorLine({ subcategories: mixed })),
    );
    expect(changed.lines[0]!.subcategories).toEqual(['shower_screens']);
  });

  it('keeps a lone TV mount’s own filing when its intake line names no skill', () => {
    const mount = (description: string) => ({
      ...ANSWER,
      lines: [
        {
          ...ANSWER.lines[0]!,
          line_key: 'intake-1',
          description,
          category: 'tv_mounting',
          subcategory: 'tv_bracket',
          materials: [],
        },
      ],
    });
    const intake = [{ lineKey: 'intake-1', title: 'Wall mount 55in TV', category: 'tv_mounting' }];
    const earlier = prior(
      priorLine({
        lineKey: 'intake-1',
        description: 'Wall mount 55in TV',
        category: 'tv_mounting',
        subcategories: ['tv_bracket'],
      }),
    );
    expect(settleDraft(mount('Wall mount 55in TV'), [], earlier, intake).lines[0]!.subcategories).toEqual([
      'tv_bracket',
    ]);
    expect(settleDraft(mount('Wall mount 55in TV'), [], null, intake).lines[0]!.subcategories).toEqual([
      'tv_bracket',
    ]);
  });

  it('words a draft for the work kept when a gas line is taken out of it', () => {
    const gas = {
      ...ANSWER.lines[0]!,
      line_key: null,
      description: 'Service the gas boiler',
      category: null,
      subcategory: null,
      materials: [],
    };
    const settled = settleDraft(
      {
        ...ANSWER,
        lines: [{ ...gas, description: 'Replace a kitchen tap', category: 'plumbing_minor' }, gas],
        explanation: 'We will service the boiler and replace the tap.',
        headline: 'Boiler serviced and tap replaced',
        job_top_line: 'Boiler service and a new tap',
      },
      [],
      null,
    );
    expect(`${settled.explanation} ${settled.headline} ${settled.jobTopLine}`).not.toMatch(/boiler|gas/i);
    expect(settled.explanation).toContain('Replace a kitchen tap');
  });

  it('keeps the gas flag a model sets when it leaves the boiler out, and searches for no boiler part', async () => {
    const searched: string[][] = [];
    const run = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null },
      {
        ...tools(),
        materials_search: async (terms) => {
          searched.push([...terms]);
          return [];
        },
      },
      new FakeModelClient({
        specialist: () => ({
          ...ANSWER,
          lines: [
            { ...ANSWER.lines[0]!, line_key: 'line-1', description: 'Replace a kitchen tap', materials: [] },
            {
              ...ANSWER.lines[0]!,
              line_key: 'line-2',
              description: 'Service the gas boiler',
              materials: [],
            },
          ],
          no_catalogue_match: [
            { line: 'Replace a kitchen tap', material: 'tap washer', quantity: 1 },
            { line: 'line-2', material: 'boiler heat exchanger', quantity: 1 },
          ],
          gas_work: true,
        }),
      }),
    );
    expect(run.draft!.gasWork).toBe(true);
    expect(searched.flat().join(' ')).not.toMatch(/boiler|exchanger/i);
    expect(searched.flat().join(' ')).toMatch(/washer/i);
    const plain = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null },
      tools(),
      new FakeModelClient({ specialist: () => ({ ...ANSWER, gas_work: true }) }),
    );
    expect(plain.draft!.gasWork).toBe(true);
  });

  it('prefers the unique earlier line’s full filing to the intake’s own for a renumbered import', () => {
    const settled = settleDraft(
      showerAnswer('Replace the electric shower in the bathroom', 'line_1'),
      [],
      prior(priorLine({ subcategories: ['shower_screens', 'sockets_switches'] })),
      [
        {
          lineKey: 'line_1',
          title: 'Replace the electric shower',
          category: 'bathroom_fitting',
          subcategories: ['shower_screens'],
        },
      ],
    );
    expect(settled.lines[0]!.subcategories).toEqual(['shower_screens', 'sockets_switches']);
  });

  it('words a flagged gas draft and an either-or pair from the work that is priced', () => {
    const tap = { ...ANSWER.lines[0]!, line_key: 'a', description: 'Replace a kitchen tap', materials: [] };
    const option = {
      ...tap,
      line_key: 'b',
      description: 'Replace a kitchen tap, chrome',
      instead_of: 'Replace a kitchen tap',
    };
    const settled = settleDraft(
      {
        ...ANSWER,
        lines: [tap, option],
        gas_work: true,
        explanation: 'We will service the boiler and replace the tap.',
        headline: 'Boiler and tap',
        job_top_line: 'Boiler serviced and tap replaced',
      },
      [],
      null,
    );
    expect(settled.gasWork).toBe(true);
    expect(`${settled.explanation} ${settled.headline} ${settled.jobTopLine}`).not.toMatch(/boiler|gas/i);
    expect(settled.jobTopLine).toBe('Replace a kitchen tap or Replace a kitchen tap, chrome');
  });

  it('refuses a draft that leaves a described job out for a gas line, rather than pricing the gas line as a spare', async () => {
    const answer = (...lines: QuoteAgentOutput['lines']) => ({ ...ANSWER, lines, no_catalogue_match: [] });
    const door = { ...ANSWER.lines[0]!, line_key: null, description: 'Rehang the back door', materials: [] };
    const boiler = { ...door, description: 'Service the gas boiler', category: null };
    const run = await runQuoteAgent(
      {
        brief: {},
        handyman: 'party:h',
        address: null,
        intakeLines: [
          { lineKey: 'intake-1', title: 'Rehang the back door', category: 'door_fitting' },
          { lineKey: 'intake-2', title: 'Put up two shelves in the alcove', category: 'shelving' },
        ],
      },
      tools(),
      new FakeModelClient({ specialist: () => answer(door, boiler) }),
    );
    expect(run.draft).toBeNull();
    expect(run.error).toMatch(/left out a job/);
  });

  it('does not call a described gas job missing when the model leaves it off and flags it', async () => {
    const tap = {
      ...ANSWER.lines[0]!,
      line_key: 'intake-1',
      description: 'Replace a dripping tap',
      materials: [],
    };
    const intakeLines = [
      { lineKey: 'intake-1', title: 'Replace a dripping tap', category: 'plumbing_minor' },
      { lineKey: 'intake-2', title: 'Service the gas boiler' },
    ];
    const run = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null, intakeLines },
      tools(),
      new FakeModelClient({
        specialist: () => ({ ...ANSWER, lines: [tap], gas_work: true, no_catalogue_match: [] }),
      }),
    );
    expect(run.error).toBeUndefined();
    expect(run.draft!.lines.map((line) => line.description)).toEqual(['Replace a dripping tap']);
    expect(run.draft!.gasWork).toBe(true);
    // Other work missing is still caught beside a gas job the model left off.
    const lost = await runQuoteAgent(
      {
        brief: {},
        handyman: 'party:h',
        address: null,
        intakeLines: [
          ...intakeLines,
          { lineKey: 'intake-3', title: 'Put up two shelves in the alcove', category: 'shelving' },
        ],
      },
      tools(),
      new FakeModelClient({
        specialist: () => ({ ...ANSWER, lines: [tap], gas_work: true, no_catalogue_match: [] }),
      }),
    );
    expect(lost.error).toMatch(/left out a job/);
  });

  it('flags a described boiler the model left off unflagged, words the draft without it, and charges the tap none of its parts', async () => {
    const tap = {
      ...ANSWER.lines[0]!,
      line_key: 'intake-1',
      description: 'Replace a dripping tap',
      materials: [],
    };
    const answer = {
      ...ANSWER,
      lines: [tap],
      gas_work: false,
      explanation: 'We will service the boiler and replace the tap.',
      headline: 'Boiler and tap',
      job_top_line: 'Boiler serviced and tap replaced',
      no_catalogue_match: [
        { line: 'intake-2', material: 'boiler pressure valve', quantity: 1, estimated_unit_cost_pence: 4500 },
        {
          line: 'Replace a dripping tap',
          material: 'tap washer',
          quantity: 1,
          estimated_unit_cost_pence: 300,
        },
      ],
    };
    const searched: string[][] = [];
    const run = await runQuoteAgent(
      {
        brief: {},
        handyman: 'party:h',
        address: null,
        intakeLines: [
          { lineKey: 'intake-1', title: 'Replace a dripping tap', category: 'plumbing_minor' },
          { lineKey: 'intake-2', title: 'Service the gas boiler' },
        ],
      },
      {
        ...tools(),
        materials_search: async (terms: string[]) => {
          searched.push(terms);
          return [];
        },
      },
      new FakeModelClient({ specialist: () => answer }),
    );
    expect(run.error).toBeUndefined();
    const draft = run.draft!;
    expect(draft.gasWork).toBe(true);
    expect(`${draft.explanation} ${draft.headline} ${draft.jobTopLine}`).not.toMatch(/boiler|gas/i);
    expect(draft.lines[0]!.allowances.map((a) => a.name)).toEqual(['tap washer']);
    expect(searched.flat().join(' ')).not.toMatch(/boiler/);
  });

  it('refuses a boiler-only job as gas work when the model returns no line, and a tap the answer leaves out as missing work', async () => {
    const ask = (title: string) =>
      runQuoteAgent(
        { brief: {}, handyman: 'party:h', address: null, intakeLines: [{ lineKey: 'intake-1', title }] },
        tools(),
        new FakeModelClient({ specialist: () => ({ ...ANSWER, lines: [], no_catalogue_match: [] }) }),
      );
    expect((await ask('Service the gas boiler')).error).toMatch(/gas work only/);
    // A named job the answer leaves out is missing work, a different exit from an empty draft.
    expect((await ask('Replace a dripping tap')).error).toMatch(/left out a job/);
  });

  it('gives the plain no-lines reason for an empty answer when nothing was described', async () => {
    const run = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null },
      tools(),
      new FakeModelClient({ specialist: () => ({ ...ANSWER, lines: [], no_catalogue_match: [] }) }),
    );
    expect(run.draft).toBeNull();
    expect(run.error).toBe('the draft has no lines');
  });

  it('never drafts gas work as a line, and marks the draft, whatever category the model gave it', () => {
    const answer = (description: string, category: string | null) => ({
      ...ANSWER.lines[0]!,
      line_key: null,
      description,
      category,
      subcategory: null,
      materials: [],
    });
    const settled = settleDraft(
      {
        ...ANSWER,
        lines: [answer('Service the gas boiler', null), answer('Replace a kitchen tap', 'plumbing_minor')],
      },
      [],
      null,
    );
    expect(settled.lines.map((line) => line.description)).toEqual(['Replace a kitchen tap']);
    expect(settled.gasWork).toBe(true);
  });

  it('takes no skills from a withdrawn line', () => {
    const socket = (lineKey: string | null) => ({
      ...ANSWER,
      lines: [
        {
          ...ANSWER.lines[0]!,
          line_key: lineKey,
          description: 'Replace a socket outdoors',
          category: 'electrical_minor',
          subcategory: 'outdoor_electrics',
          materials: [],
        },
      ],
    });
    const earlier = prior(
      priorLine({
        description: 'Replace a socket',
        category: 'electrical_minor',
        subcategories: ['sockets_switches'],
      }),
    );
    for (const key of [null, 'imported-0']) {
      expect(settleDraft(socket(key), [], earlier).lines[0]!.subcategories).toEqual(['sockets_switches']);
      const withdrawn = settleDraft(socket(key), [], earlier, [], [], [], ['imported-0']);
      expect(withdrawn.lines[0]!.subcategories).toEqual(['outdoor_electrics']);
    }
  });

  it('files a reprice from the work that stands, not a withdrawn earlier line', async () => {
    const earlier = prior(
      priorLine({
        description: 'Replace a socket',
        category: 'electrical_minor',
        subcategories: ['sockets_switches'],
      }),
    );
    const answer = {
      ...ANSWER,
      lines: [
        {
          ...ANSWER.lines[0]!,
          line_key: null,
          description: 'Replace a socket outdoors',
          category: 'electrical_minor',
          subcategory: 'outdoor_electrics',
          materials: [],
        },
      ],
    };
    const run = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null, withdrawnKeys: ['imported-0'] },
      tools(earlier),
      new FakeModelClient({ specialist: () => answer }),
    );
    expect(run.draft!.lines.map((l) => l.subcategories)).toEqual([['outdoor_electrics']]);
  });

  it('prefers a standing filing, then the intake’s for the same work, to the model’s guess', () => {
    const light = (lineKey: string) => ({
      ...ANSWER,
      lines: [
        {
          ...ANSWER.lines[0]!,
          line_key: lineKey,
          description: 'Replace one ceiling light fitting',
          category: 'electrical_minor',
          subcategory: 'sockets_switches',
          materials: [],
        },
      ],
    });
    const intake = (lineKey: string) => [
      {
        lineKey,
        title: 'Replace one ceiling light fitting',
        category: 'electrical_minor',
        subcategories: ['light_fittings'],
      },
    ];
    // Lines from before filing existed hold an empty list: it gives way to the intake, not to the guess.
    const empty = (lineKey: string) =>
      prior(
        priorLine({
          lineKey,
          description: 'Replace one ceiling light fitting',
          category: 'electrical_minor',
          subcategories: [],
        }),
      );
    for (const key of ['line_1', 'imported-0'])
      expect(settleDraft(light(key), [], empty('imported-0'), intake(key)).lines[0]!.subcategories).toEqual([
        'light_fittings',
      ]);
    // A different work under the intake's key takes the model's reading.
    expect(
      settleDraft(
        { ...light('line_1'), lines: [{ ...light('line_1').lines[0]!, description: 'Replace a socket' }] },
        [],
        empty('imported-0'),
        intake('line_1'),
      ).lines[0]!.subcategories,
    ).toEqual(['sockets_switches']);
  });

  it('keeps the skills the intake filed a line to, so the first draft is not refiled from nothing', () => {
    const settled = settleDraft(
      {
        ...ANSWER,
        lines: [
          {
            ...ANSWER.lines[0]!,
            line_key: 'intake-1',
            description: 'Replace one ceiling light fitting',
            category: 'electrical_minor',
            subcategory: null,
            materials: [],
          },
        ],
      },
      [],
      null,
      [
        {
          lineKey: 'intake-1',
          title: 'Replace one ceiling light fitting',
          category: 'electrical_minor',
          subcategories: ['light_fittings'],
        },
      ],
    );
    expect(settled.lines[0]!.subcategories).toEqual(['light_fittings']);
  });

  // The price-first test (the captain, HAO-846): each open question carries the line as it would be under
  // the other answer, priced like an either-or option and never added to the quote.
  it("carries each open question's other answer as a line for the price-first record, and changes no line", async () => {
    const plain = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null, intakeLines: [] },
      tools(),
      new FakeModelClient({ specialist: () => ANSWER }),
    );
    const other = {
      instead_of: 'Replace kitchen mixer tap',
      description: 'Replace kitchen mixer tap and fit new isolation valves',
      hours: 2,
      materials: [{ ref: 'sku:isolation-valve-15mm', quantity: 2 }],
    };
    const measured = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null, intakeLines: [] },
      tools(),
      new FakeModelClient({
        specialist: () => ({
          ...ANSWER,
          open_questions: [
            { ...ANSWER.open_questions[0]!, other_answer: other },
            {
              question: 'Which colour?',
              impact: 'low' as const,
              field: null,
              choice: true,
              other_answer: null,
            },
            {
              question: 'Is the wall brick?',
              impact: 'medium' as const,
              field: null,
              other_answer: { ...other, instead_of: 'a line that is not there' },
            },
            {
              question: 'Is there a stopcock?',
              impact: 'medium' as const,
              field: null,
              other_answer: { ...other, materials: [{ ref: 'sku:not-on-the-list', quantity: 1 }] },
            },
            { question: 'Is the tap chrome?', impact: 'medium' as const, field: null, other_answer: null },
            { question: 'Is parking easy?', impact: 'medium' as const, field: null },
          ],
        }),
      }),
    );
    const [valve, colour, wall, stopcock, chrome, parking] = measured.draft!.priceFirst!;
    expect(valve).toMatchObject({
      question: 'Is there an isolation valve under the sink?',
      twoAnswers: false,
    });
    expect(valve!.other).toMatchObject({
      insteadOf: measured.draft!.lines[0]!.lineKey,
      description: 'Replace kitchen mixer tap and fit new isolation valves',
      minutes: 120,
      materials: [{ ref: 'sku:isolation-valve-15mm', quantity: 2 }],
    });
    // No answer, no matching line and an item off the price list are each left unmeasured, never guessed.
    expect([colour!.other, wall!.other, stopcock!.other]).toEqual([null, null, null]);
    expect(colour!.twoAnswers).toBe(true);
    // Only an explicit null says no answer moves the price (recorded as no swing); an absent answer, an
    // unmatched line and an off-list item say nothing, so the lane records them as unmeasured.
    expect([valve, colour, wall, stopcock, chrome, parking].map((q) => q!.unchanging)).toEqual([
      false,
      false,
      false,
      false,
      true,
      false,
    ]);
    expect(measured.draft!.lines).toEqual(plain.draft!.lines);
    expect(measured.draft!.lines.some((line) => line.insteadOf)).toBe(false);
  });

  it('reads its tools, makes one call that shows no money, and settles the draft in code', async () => {
    const client = new FakeModelClient({ specialist: () => ANSWER });
    const run = await runQuoteAgent(
      { brief: { category: 'tap_replacement', tap_type: 'mixer' }, handyman: 'party:h', address: 'NG9 1AA' },
      tools(),
      client,
    );
    expect(run.error).toBeUndefined();
    expect(run.toolCalls.map((c) => c.name)).toEqual([
      'rate_card',
      'materials_catalogue',
      'materials_search',
      'similar_past_quotes',
      'prior_attempt',
      // The part the answer could not match is searched by its own name, once.
      'materials_search',
      'suggest_slots',
      'suggest_slots',
      'suggest_slots',
    ]);
    expect(run.toolCalls[6]!.args).toMatchObject({ tier: 'pick_a_day', minutes: 90 });
    expect(client.calls).toHaveLength(1);
    expect(client.calls[0]!.model).toBe('claude-sonnet-5-5');
    expect(client.calls[0]!.user).not.toMatch(/£|pence|5500|4500/);
    expect(client.calls[0]!.system).toMatch(/never set a price/);
    // HAO-1046: its own past quotes' times drifted upward when it copied them, so it sees how work
    // was described and never how long it took.
    expect(client.calls[0]!.user).toContain('tap_replacement: Swap mixer tap, mixer tap');
    expect(client.calls[0]!.user).not.toMatch(/Swap mixer tap, 1\.5h/);
    expect(client.calls[0]!.system).not.toMatch(/use its description and its time/);
    // The emitted model prompt is an intentional interface: the SDK's structured-output
    // helper may relax enum constraints, so the model must also see the closed vocabulary.
    const categoryInstruction = client.calls[0]!.system.split('\n').find((line) =>
      line.startsWith('category:'),
    )!;
    const categories = categoryInstruction.slice(
      categoryInstruction.indexOf('['),
      categoryInstruction.indexOf(']') + 1,
    );
    expect(JSON.parse(categories)).toEqual(JOB_CATEGORIES);

    const draft = run.draft!;
    // The invented item is off the line and is an open question; the draft carries none.
    expect(draft.lines[0]!.materials.map((m) => m.ref)).toEqual([
      'sku:mixer-tap-chrome',
      'sku:flexi-tap-connector-pair',
    ]);
    expect(draft.removedItems).toEqual(['sku:made-up-tap-washer']);
    expect(draft.openQuestions.map((q) => q.question)).toEqual([
      'Is there an isolation valve under the sink?',
      'No catalogue item matches "sku:made-up-tap-washer" for "Replace kitchen mixer tap": which item should it be?',
      'No catalogue item matches tap washer for "Replace kitchen mixer tap": which item should it be?',
    ]);
    // Time to the quarter hour; the key is the agent's own on a first attempt.
    expect(draft.lines[0]).toMatchObject({
      lineKey: 'line-1',
      hours: 1.5,
      minutes: 90,
      unit: 'hour',
      quantity: 1.5,
    });
    expect(draft.flexDates).toEqual({
      pick_a_day: [{ date: '2026-11-09', routeReason: 'pick_a_day reason' }],
      flex: [{ date: '2026-11-10', routeReason: 'flex reason' }],
      relax: [{ date: '2026-11-10', routeReason: 'relax reason' }],
    });
    // £141.10, to the pound as the launch set rounds.
    expect(previewQuotePrice(draft).totalPence).toBe(14_100);
    expect(draft.openQuestions).toContainEqual({
      question: 'Is there an isolation valve under the sink?',
      impact: 'high',
      field: 'isolation_valve',
    });
    expect(reopensGate(draft)).toBe(true);
    expect(reopensGate({ openQuestions: draft.openQuestions.filter((q) => q.impact !== 'high') })).toBe(
      false,
    );
  });

  it('writes the questions that would reopen the gate again as assumptions on the lines they are about', () => {
    const line = { assumptions: ['One door only'], description: 'Plane bottom of one door' };
    const draft = {
      lines: [line, { ...line, assumptions: [] }],
      openQuestions: [
        { question: 'Is it a fire door?', impact: 'high' as const, field: 'door_type' },
        { question: 'Is it painted?', impact: 'low' as const, field: null },
      ],
    };
    const assumed = assumeReopeningQuestions(draft);
    const note = 'Still to confirm: Is it a fire door? The handyman checks this on arrival.';
    expect(assumed.lines.map((l) => l.assumptions)).toEqual([['One door only', note], [note]]);
    expect(assumed.openQuestions.map((q) => q.impact)).toEqual(['medium', 'low']);
    expect(reopensGate(assumed)).toBe(false);
    // Nothing that would reopen the gate: the draft as it was.
    const quiet = { lines: [line], openQuestions: [draft.openQuestions[1]!] };
    expect(assumeReopeningQuestions(quiet)).toBe(quiet);
  });

  // Production, Nov 2026: a job of three parts (decking tiles, a door, a hallway floor) carried the
  // floor's question on the door's line. A question is written on the line it is about, and only there.
  it('writes a question that would reopen the gate on its own line only', () => {
    const draft = {
      lines: [
        { assumptions: [], description: 'Lay decking tiles on the patio', category: 'flooring' },
        { assumptions: ['Door supplied by the customer'], description: 'Hang an internal door' },
        { assumptions: [], description: 'Sand the hallway floor' },
      ],
      openQuestions: [
        { question: 'Are the hallway boards solid?', impact: 'high' as const, field: 'floor_type' },
        { question: 'Is the door a fire door?', impact: 'high' as const, field: 'door_type' },
        { question: 'Is there parking outside?', impact: 'high' as const, field: null },
      ],
    };
    const note = (q: string) => `Still to confirm: ${q} The handyman checks this on arrival.`;
    const whole = note('Is there parking outside?');
    expect(assumeReopeningQuestions(draft).lines.map((l) => l.assumptions)).toEqual([
      [whole],
      ['Door supplied by the customer', note('Is the door a fire door?'), whole],
      [note('Are the hallway boards solid?'), whole],
    ]);
  });

  // The local messaging bench, 5 Nov 2026: a curtain pole draft asked, at high impact and under the
  // field name `assumptions`, what the walls above the windows were. The customer was asked, and a
  // second version was drafted from the answer. The wall is the quote's assumption, not a question.
  it('keeps a question about an assumed detail for the handyman, and states the assumption on the line', () => {
    const wall = {
      key: 'wall_type',
      label: 'Plasterboard, brick or block above the window',
      evidence: 'answer' as const,
      minConfidence: 0.7,
      optional: true,
      askMatch: '\\bwalls?\\b|\\bplasterboard\\b|\\bbrick\\b',
      assume: 'Assumes solid brick or block wall',
      askWhenSaid: '\\bplasterboard\\b',
      jobCategory: 'curtain_blinds',
    };
    const draft = {
      lines: [
        { assumptions: ['Poles supplied by the customer'], category: 'curtain_blinds' },
        { assumptions: [], category: 'door_fitting' },
      ],
      openQuestions: [
        {
          question: 'What are the walls above the windows made of?',
          impact: 'high' as const,
          field: 'assumptions',
        },
        { question: 'Is it a fire door?', impact: 'high' as const, field: 'door_type' },
      ],
    };
    const mixedWall = {
      ...wall,
      key: jobFieldKey('wall_type', 'fit curtain pole'),
      questionJobs: ['mount TV', 'fit curtain pole'],
    };
    const mixed = {
      ...draft,
      openQuestions: [
        {
          question: 'Is the TV wall plasterboard?',
          impact: 'high' as const,
          field: jobFieldKey('wall_type', 'mount TV'),
        },
        { question: 'Is the TV wall plasterboard?', impact: 'high' as const, field: 'assumptions' },
        { question: 'Is the curtain pole wall brick?', impact: 'high' as const, field: 'assumptions' },
      ],
    };
    expect(settleAssumedQuestions(mixed, [mixedWall]).openQuestions.map((q) => q.impact)).toEqual([
      'high',
      'high',
      'medium',
    ]);
    const settled = settleAssumedQuestions(draft, [wall]);
    // Stated once, on the line of its own kind of work, with no "Still to confirm" beside it.
    expect(settled.lines.map((l) => l.assumptions)).toEqual([
      ['Poles supplied by the customer', 'Assumes solid brick or block wall'],
      [],
    ]);
    // The wall question no longer reopens the gate; a question about anything else still does.
    expect(settled.openQuestions.map((q) => q.impact)).toEqual(['medium', 'high']);
    expect(reopensGate({ openQuestions: [settled.openQuestions[0]!] })).toBe(false);
    // Already stated by the intake's line: not said twice. No line of that kind: on every line.
    const stated = { ...draft, lines: [{ assumptions: [wall.assume], category: 'curtain_blinds' }] };
    expect(settleAssumedQuestions(stated, [wall]).lines[0]!.assumptions).toEqual([wall.assume]);
    const other = { ...draft, lines: [{ assumptions: [], category: 'other' }] };
    expect(settleAssumedQuestions(other, [wall]).lines[0]!.assumptions).toEqual([wall.assume]);
    // Nothing assumed on this case: the draft as it was.
    expect(settleAssumedQuestions(draft, [])).toBe(draft);
  });

  it.each(['Install roller blinds', 'Unrelated work'])(
    'places a scoped assumption only on its own line: %s',
    (description) => {
      const field = {
        key: jobFieldKey('wall_type', 'fit blinds'),
        label: 'Wall',
        evidence: 'answer' as const,
        minConfidence: 0.7,
        assume: 'Assumes solid brick or block wall',
        askMatch: 'wall',
        questionJobs: ['fit blinds', 'mount TV'],
        jobCategory: 'curtain_blinds',
      };
      const draft = {
        lines: [
          { description, category: 'curtain_blinds', assumptions: [] as string[] },
          { description: 'Mount TV on plasterboard', category: 'tv_mounting', assumptions: [] as string[] },
        ],
        openQuestions: [
          { question: 'Is the blind wall plasterboard?', impact: 'high' as const, field: 'assumptions' },
        ],
      };
      const settled = settleAssumedQuestions(draft, [field]);
      expect(settled.lines.map((line) => line.assumptions)).toEqual([
        description === 'Install roller blinds' ? [field.assume] : [],
        [],
      ]);
      expect(settled.openQuestions[0]!.impact).toBe('medium');
    },
  );

  it('keeps the same wall assumption once on each owning window-job line', () => {
    const assumption = 'Assumes solid brick or block wall';
    const jobs = ['fit curtain poles', 'fit blinds', 'fit door'];
    const fields = jobs.slice(0, 2).map((job) => ({
      key: jobFieldKey('wall_type', job),
      label: 'Wall',
      evidence: 'answer' as const,
      minConfidence: 0.7,
      assume: assumption,
      questionJobs: jobs,
      jobCategory: 'curtain_blinds',
    }));
    const draft = {
      lines: jobs.map((description) => ({ description, assumptions: [] as string[] })),
      openQuestions: [{ question: 'Is the door a fire door?', field: 'door_type', impact: 'high' as const }],
    };
    const settled = settleAssumedQuestions(draft, fields);
    expect(settled.lines.map((line) => line.assumptions)).toEqual([[assumption], [assumption], []]);
    expect(settleAssumedQuestions(settled, fields)).toEqual(settled);
    expect(settled.openQuestions).toEqual(draft.openQuestions);
  });

  it('keeps the prior attempt’s key for the same work on a redraft, and gives new work a new key', async () => {
    const prior: PriorAttempt = {
      versionNo: 1,
      lines: [{ lineKey: 'line-1', description: 'Replace kitchen mixer tap', hours: 1.5, materials: [] }],
      openQuestions: [{ question: 'Is there an isolation valve under the sink?', impact: 'high' }],
      clarification: 'There is no isolation valve: fit one.',
    };
    const client = new FakeModelClient({
      specialist: () => ({
        ...ANSWER,
        lines: [
          {
            ...ANSWER.lines[0]!,
            line_key: 'line-1',
            materials: [{ ref: 'sku:mixer-tap-chrome', quantity: 1 }],
          },
          {
            line_key: 'line-9',
            description: 'Fit an isolation valve',
            hours: 0.25,
            materials: [{ ref: 'sku:isolation-valve-15mm', quantity: 1 }],
            confidence: 0.9,
            category: 'plumbing_minor',
            not_included: [],
            assumptions: [],
          },
        ],
        open_questions: [],
        no_catalogue_match: [],
      }),
    });
    const run = await runQuoteAgent(
      { brief: { category: 'tap_replacement' }, handyman: 'party:h', address: null, tiers: ['flex'] },
      tools(prior),
      client,
    );
    expect(client.calls[0]!.user).toMatch(/There is no isolation valve: fit one\./);
    expect(client.calls[0]!.user).toContain('"lineKey":"line-1"');
    expect(client.calls[0]!.user).toContain('"description":"Replace kitchen mixer tap"');
    expect(run.draft!.lines.map((l) => l.lineKey)).toEqual(['line-1', 'line-2']);
    expect(Object.keys(run.draft!.flexDates)).toEqual(['flex']);
  });

  it('drafts each line with its steps, the quote with its headline, from the brief and what the photos showed', async () => {
    const client = new FakeModelClient({
      specialist: () => ({
        ...ANSWER,
        lines: [
          {
            ...ANSWER.lines[0]!,
            scope_steps: [
              'Protect the area: dust sheet down under the sink before any work starts',
              'Isolate water: turn off the supply at the valve under the sink',
              'Isolate water: turn off the supply at the valve under the sink',
              'Fit new tap: connect the mixer and its flexible hoses',
              'Test and tidy: check for leaks and clear away the old tap',
              'One step too many: a fifth step is dropped',
            ],
          },
        ],
        headline: 'Kitchen tap swapped, no more drips',
        job_top_line: 'Kitchen mixer tap replaced',
      }),
    });
    const run = await runQuoteAgent(
      {
        brief: { category: 'tap_replacement' },
        mediaAnalysis: ['Photo: a chrome mixer tap dripping from the spout, a valve visible under the sink'],
        handyman: 'party:h',
        address: null,
      },
      tools(),
      client,
    );
    expect(client.calls[0]!.user).toContain('What the photos show:\nPhoto: a chrome mixer tap dripping');
    expect(client.calls[0]!.system).toMatch(/^scope_steps: /m);
    expect(client.calls[0]!.system).toMatch(/^headline: /m);
    const draft = run.draft!;
    // Duplicates dropped, at most four, each "Lead: clause".
    expect(draft.lines[0]!.scopeSteps).toEqual([
      'Protect the area: dust sheet down under the sink before any work starts',
      'Isolate water: turn off the supply at the valve under the sink',
      'Fit new tap: connect the mixer and its flexible hoses',
      'Test and tidy: check for leaks and clear away the old tap',
    ]);
    expect(draft.lines[0]).toMatchObject({
      category: 'plumbing_minor',
      assumptions: ['Isolation valves work'],
    });
    expect(draft.headline).toBe('Kitchen tap swapped, no more drips');
    expect(draft.jobTopLine).toBe('Kitchen mixer tap replaced');
  });

  it('reads an older answer with no steps or headline as empty ones', async () => {
    const run = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null },
      tools(),
      new FakeModelClient({ specialist: () => ANSWER }),
    );
    expect(run.draft!.lines[0]!.scopeSteps).toEqual([]);
    expect(run.draft!).toMatchObject({ headline: '', jobTopLine: '' });
  });

  // A job needing a survey is complex, and Ben checks its price first (HAO-31's approved plan).
  it.each([
    [{ ...ANSWER, survey_needed: true }, true],
    [{ ...ANSWER, survey_needed: false }, false],
    // An answer recorded before the question was asked reads as no survey.
    [ANSWER, false],
  ])('carries whether the job must be seen on site first (%#)', async (answer, surveyNeeded) => {
    const run = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null },
      tools(),
      new FakeModelClient({ specialist: () => answer }),
    );
    expect(run.draft!.surveyNeeded).toBe(surveyNeeded);
  });

  it('previews the price as the price writer prices it, with the business’s factors where they are given', async () => {
    const run = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null },
      tools(),
      new FakeModelClient({ specialist: () => ANSWER }),
    );
    const draft = run.draft!;
    // The launch set rounds: £141.10 to the pound, £141.
    const rounded = previewQuotePrice(draft);
    expect(rounded.totalPence).toBe(14_100);
    expect(rounded.entries.map((e) => e.name)).toEqual([
      'rate_card_labour',
      'category_floor',
      'materials_markup',
      'time_block',
      'minimum_charge',
      'whole_pounds',
    ]);
    // A business with whole pounds switched off is previewed at its own factors: £141.10 as priced.
    const exact = previewQuotePrice(draft, {
      config: { ...DEFAULT_PRICE_FACTORS, whole_pounds: { enabled: false, version: 1 } },
      inputs: NO_FACTOR_INPUTS,
    });
    expect(exact.totalPence).toBe(14_110);
    expect(exact.entries.map((e) => e.name)).toEqual([
      'rate_card_labour',
      'category_floor',
      'materials_markup',
      'time_block',
      'minimum_charge',
    ]);
  });

  // The founder's quote review of 28 Nov 2026: a board's profile and thickness and what is under the
  // floor are nothing a customer would know, so the quote assumes them.
  it('writes a detail only a trade can judge as what its line assumes, and sends nothing back', () => {
    const line = (description: string, category: string) => ({
      ...ANSWER.lines[0]!,
      line_key: null,
      description,
      category,
      materials: [],
      assumptions: [],
    });
    const asks = (question: string, field: string | null) => ({ question, impact: 'high' as const, field });
    const settled = settleDraft(
      {
        ...ANSWER,
        lines: [
          line('Refit floorboards across one room', 'flooring'),
          line('Replace kitchen mixer tap', 'plumbing_minor'),
        ],
        no_catalogue_match: [],
        open_questions: [
          asks('Are the floorboards tongue and groove, and what thickness?', 'board_profile'),
          asks('What is under the floorboards: joists or concrete?', null),
          asks('Are the decking joists rotten?', 'joist_condition'),
        ],
      },
      [],
      null,
    );
    expect(settled.lines.map((l) => l.assumptions)).toEqual([
      [
        'Assumes a standard board type and profile, checked on arrival.',
        'Assumes a standard thickness, checked on arrival.',
        'What lies under the floor is checked on arrival.',
      ],
      [],
    ]);
    // The first two go to the handyman with the draft; the gate's own field is still asked.
    expect(settled.openQuestions.map((q) => q.impact)).toEqual(['medium', 'medium', 'high']);
  });

  // The founder's choice for a customer who asks for a price two ways: the quote shows both as
  // either-or lines and the customer keeps one.
  it('keeps two ways of doing the same work as one either-or pair, the days fitting the longer', async () => {
    const refit = {
      ...ANSWER.lines[0]!,
      description: 'Refit the loose floorboards',
      category: 'flooring',
      materials: [],
      hours: 1.5,
      instead_of: null,
    };
    const replace = {
      ...refit,
      description: 'Replace the damaged floorboards',
      hours: 3,
      instead_of: 'Refit the loose floorboards',
    };
    const offered: number[] = [];
    const inMemory = tools();
    const run = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null },
      {
        ...inMemory,
        suggest_slots: (handyman, address, tier, minutes) => {
          offered.push(minutes);
          return inMemory.suggest_slots(handyman, address, tier, minutes);
        },
      },
      new FakeModelClient({
        specialist: () => ({ ...ANSWER, lines: [refit, replace], no_catalogue_match: [] }),
      }),
    );
    expect(run.draft!.lines.map((line) => [line.lineKey, line.insteadOf])).toEqual([
      ['line-1', undefined],
      ['line-2', 'line-1'],
    ]);
    expect([...new Set(offered)]).toEqual([180]);
    expect(previewQuotePrice(run.draft!).lines.map((line) => line.key)).toEqual(['line-1']);
  });

  it('asks the handyman about an option that names no line it could replace', () => {
    const settled = settleDraft(
      {
        ...ANSWER,
        lines: [{ ...ANSWER.lines[0]!, materials: [], instead_of: 'Sand the stairs' }],
        open_questions: [],
        no_catalogue_match: [],
      },
      [],
      null,
    );
    expect(settled.lines[0]!.insteadOf).toBeUndefined();
    expect(settled.openQuestions.map((q) => q.question)).toEqual([
      'Is "Replace kitchen mixer tap" instead of other work here, or as well as it?',
    ]);
  });

  // The captain, 6 Dec 2026, on a shower over a bath priced without knowing whether it was electric
  // or a mixer: "we shoulld of pushed for an anwer or gave the option of the choice on the quote".
  describe('a choice between two ways of doing the work goes on the quote, not to the customer', () => {
    const electric = {
      ...ANSWER.lines[0]!,
      description: 'Fit electric shower over bath',
      category: 'plumbing_minor',
      materials: [],
      hours: 3,
      instead_of: null,
    };
    const mixer = { ...electric, description: 'Fit mixer shower over bath', hours: 4 };
    const which = {
      question: 'Is it an electric or a mixer shower?',
      impact: 'high' as const,
      field: null,
      choice: true,
    };
    const answer = (lines: QuoteAgentOutput['lines']): QuoteAgentOutput => ({
      ...ANSWER,
      lines,
      open_questions: [which],
      no_catalogue_match: [],
    });
    const quote = (client: FakeModelClient) =>
      runQuoteAgent(
        { brief: { job: 'Fit a shower over the bath' }, handyman: 'party:h', address: null },
        tools(),
        client,
      );

    it('prices both ways as an either-or pair and asks nobody which', async () => {
      const client = new FakeModelClient({
        specialist: () => answer([electric, { ...mixer, instead_of: electric.description }]),
      });
      const draft = (await quote(client)).draft!;
      expect(client.calls).toHaveLength(1);
      expect(draft.lines.map((line) => [line.description, line.insteadOf])).toEqual([
        ['Fit electric shower over bath', undefined],
        ['Fit mixer shower over bath', 'line-1'],
      ]);
      expect(draft.openQuestions).toEqual([]);
      expect(reopensGate(draft)).toBe(false);
      expect(assumeReopeningQuestions(draft).lines.flatMap((line) => line.assumptions)).toEqual(
        draft.lines.flatMap((line) => line.assumptions),
      );
    });

    it('asks the model once more for the pair when it priced the choice one way', async () => {
      const client = new FakeModelClient({
        specialist: (call) =>
          call.user.includes('Your last answer asks')
            ? answer([electric, { ...mixer, instead_of: electric.description }])
            : answer([mixer]),
      });
      const draft = (await quote(client)).draft!;
      expect(client.calls).toHaveLength(2);
      expect(client.calls[1]!.user).toContain('"Is it an electric or a mixer shower?"');
      expect(draft.lines.map((line) => line.insteadOf)).toEqual([undefined, 'line-1']);
      expect(draft.openQuestions).toEqual([]);
    });

    // The captain, 6 Dec 2026: "price both" holds for any either-or the customer asks about, not only
    // a mixer. The reading's ask rides on the intake line, and the draft is checked against it.
    it('asks for the pair when the customer asked for both and the model priced one, with no question raised', async () => {
      const asked = [
        {
          lineKey: 'line_1',
          title: 'Fit a bath panel',
          detail: `${PRICE_BOTH_MARK}tiled bath panel.`,
        },
      ];
      const client = new FakeModelClient({
        specialist: (call) =>
          call.user.includes('asked for the price of both ways')
            ? { ...answer([electric, { ...mixer, instead_of: electric.description }]), open_questions: [] }
            : { ...answer([mixer]), open_questions: [] },
      });
      const draft = (
        await runQuoteAgent(
          { brief: { job: 'Fit a bath panel' }, handyman: 'party:h', address: null, intakeLines: asked },
          tools(),
          client,
        )
      ).draft!;
      expect(client.calls).toHaveLength(2);
      expect(client.calls[1]!.user).toContain('asked for the price of both ways: tiled bath panel');
      expect(draft.lines.map((line) => line.insteadOf)).toEqual([undefined, 'line-1']);
    });

    // HAO-713 piece 1: "depends what price you can get them for" is a supply answer that turns on our
    // price, so the intake reading asks for both ways and the draft must carry the pair.
    it('asks for fitting her own part and supplying it as the pair when supply depends on our price', async () => {
      const own = { ...electric, description: 'Fit customer-supplied outdoor soffit lights' };
      const supplied = {
        ...mixer,
        description: 'Supply and fit outdoor soffit lights',
        instead_of: own.description,
      };
      const asked = [
        {
          lineKey: 'line_1',
          title: own.description,
          detail: `The customer supplies the lights. ${PRICE_BOTH_MARK}supplying and fitting the lights ourselves.`,
        },
      ];
      const client = new FakeModelClient({
        specialist: (call) =>
          call.user.includes('asked for the price of both ways')
            ? { ...answer([own, supplied]), open_questions: [] }
            : { ...answer([own]), open_questions: [] },
      });
      const draft = (
        await runQuoteAgent(
          { brief: { job: 'Outdoor soffit lights' }, handyman: 'party:h', address: null, intakeLines: asked },
          tools(),
          client,
        )
      ).draft!;
      expect(client.calls).toHaveLength(2);
      expect(client.calls[1]!.user).toContain('supplying and fitting the lights ourselves');
      expect(draft.lines.map((line) => line.description)).toEqual([own.description, supplied.description]);
      expect(draft.lines.map((line) => line.insteadOf)).toEqual([undefined, 'line-1']);
    });

    it('asks the choice as any question when the model still prices it one way', async () => {
      const client = new FakeModelClient({ specialist: () => answer([mixer]) });
      const draft = (await quote(client)).draft!;
      expect(client.calls).toHaveLength(2);
      expect(draft.lines.map((line) => line.description)).toEqual(['Fit mixer shower over bath']);
      expect(draft.openQuestions).toEqual([{ question: which.question, impact: 'high', field: null }]);
      expect(reopensGate(draft)).toBe(true);
    });
  });

  it('turns a part with no catalogue item into an allowance at its estimated cost, and never prices one at nothing in silence', () => {
    const settled = settleDraft(
      {
        ...ANSWER,
        lines: [
          {
            ...ANSWER.lines[0]!,
            materials: [{ ref: 'sku:mixer-tap-chrome', quantity: 1, customer_supplies: true }],
          },
        ],
        open_questions: [],
        no_catalogue_match: [
          {
            line: 'Replace kitchen mixer tap',
            material: 'tap washer',
            quantity: 2,
            estimated_unit_cost_pence: 120,
          },
          { line: 'Replace kitchen mixer tap', material: 'Tap tails' },
          { line: 'Replace kitchen mixer tap', material: 'Worktop sealant', customer_supplies: true },
          {
            line: 'Replace kitchen mixer tap',
            material: 'Gold tap',
            quantity: 1,
            estimated_unit_cost_pence: 900_000,
          },
        ],
      },
      [{ ref: 'sku:mixer-tap-chrome', name: 'Kitchen mixer tap, chrome', unit: 'item', unitCostPence: 5500 }],
      null,
    );
    const line = settled.lines[0]!;
    // The customer's own tap stays on the line as a flag, not as wording.
    expect(line.materials).toEqual([{ ref: 'sku:mixer-tap-chrome', quantity: 1, customerSupplies: true }]);
    expect(line.allowances).toEqual([
      { name: 'tap washer', quantity: 2, unitCostPence: 120 },
      { name: 'Worktop sealant', quantity: 1, unitCostPence: 0, customerSupplies: true },
    ]);
    // No estimate, or one no trade counter would charge: said on the line and asked, at an impact that is not low.
    expect(line.unresolved).toBe('No price for Tap tails; No price for Gold tap');
    expect(settled.openQuestions.map((q) => q.impact)).toEqual(['low', 'medium', 'medium']);
    expect(settled.openQuestions[0]!.question).toContain('tap washer');

    // The allowance is charged at the mark-up; the customer's own items at nothing.
    const price = previewQuotePrice({
      ...settled,
      flexDates: {},
      rateCard: {
        ref: 'ratecard:invented-v1',
        hourlyPence: 4500,
        minimumChargePence: 0,
        materialsMarkupBps: 2700,
      },
      catalogue: [
        { ref: 'sku:mixer-tap-chrome', name: 'Kitchen mixer tap, chrome', unit: 'item', unitCostPence: 5500 },
      ],
    });
    expect(price.lines[0]!.materialsCostPence).toBe(240);
    expect(price.lines[0]!.materialsPence).toBe(305);
  });

  it('searches the price list by the words of the job, and again by the name of a part it could not match', async () => {
    const searches: string[][] = [];
    const valve = { ref: 'sku:tap-washer-12mm', name: 'Tap washer, 12mm', unit: 'item', unitCostPence: 40 };
    const answers: QuoteAgentOutput[] = [
      {
        ...ANSWER,
        lines: [{ ...ANSWER.lines[0]!, materials: [{ ref: 'sku:mixer-tap-chrome', quantity: 1 }] }],
        no_catalogue_match: [
          {
            line: 'Replace kitchen mixer tap',
            material: 'tap washer',
            quantity: 2,
            estimated_unit_cost_pence: 120,
          },
        ],
      },
      {
        ...ANSWER,
        lines: [
          {
            ...ANSWER.lines[0]!,
            materials: [
              { ref: 'sku:mixer-tap-chrome', quantity: 1 },
              { ref: 'sku:tap-washer-12mm', quantity: 2 },
            ],
          },
        ],
        no_catalogue_match: [],
      },
    ];
    const client = new FakeModelClient({ specialist: () => answers.shift()! });
    const run = await runQuoteAgent(
      {
        brief: { category: 'tap_replacement', summary: 'Kitchen mixer dripping' },
        handyman: 'party:h',
        address: null,
      },
      {
        ...tools(),
        materials_search: async (terms) => {
          searches.push(terms);
          return terms.includes('washer') ? [valve] : [];
        },
      },
      client,
    );
    expect(run.error).toBeUndefined();
    // First by the brief's words, then by the part's own name; the second answer cites the item found.
    expect(searches[0]).toEqual(expect.arrayContaining(['kitchen', 'mixer', 'dripping']));
    expect(searches[1]).toEqual(['tap', 'washer']);
    expect(client.calls).toHaveLength(2);
    expect(client.calls[1]!.user).toContain('sku:tap-washer-12mm | Tap washer, 12mm');
    expect(run.draft!.lines[0]!.materials).toContainEqual({ ref: 'sku:tap-washer-12mm', quantity: 2 });
    expect(run.draft!.lines[0]!.allowances).toEqual([]);
  });

  // The goal: "Extra work whose words name asbestos is never priced by Handy".
  it('keeps the asbestos found work raised when its parts would be looked up and asked about again', async () => {
    const gap = { line: 'Replace kitchen mixer tap', material: 'tap washer' };
    const answers: QuoteAgentOutput[] = [
      {
        ...ANSWER,
        open_questions: [{ question: 'Is there asbestos under the old lino?', impact: 'high', field: null }],
        no_catalogue_match: [gap],
      },
      { ...ANSWER, open_questions: [], no_catalogue_match: [] },
    ];
    const run = await runQuoteAgent(
      {
        brief: { category: 'plumbing_minor' },
        handyman: 'party:h',
        address: null,
        tiers: [],
        foundWork: { description: 'Said: The tap needs replacing and the floor is up.', agreed: [] },
      },
      {
        ...tools(),
        materials_search: async (terms) =>
          terms.includes('washer')
            ? [{ ref: 'sku:tap-washer-12mm', name: 'Tap washer, 12mm', unit: 'item', unitCostPence: 40 }]
            : [],
      },
      new FakeModelClient({ specialist: () => answers.shift()! }),
    );
    expect(run.draft).toMatchObject({ asbestos: true });
  });

  it('comes back with the error and the tool calls when the model fails, and never throws', async () => {
    const run = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null },
      tools(),
      new FakeModelClient({ specialist: () => ({ error: 'offline' }) }),
    );
    expect(run.draft).toBeNull();
    expect(run.error).toBe('offline');
    // The days are read for a draft's time, so a failed call reads none.
    expect(run.toolCalls).toHaveLength(4);
    const broken = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null },
      { ...tools(), rate_card: async () => Promise.reject(new Error('no rate card')) },
      new FakeModelClient({}),
    );
    expect(broken.error).toBe('a quote tool failed: no rate card');
  });
});

/**
 * The goal: "A drafted quote never silently loses a piece of work the intake read from the
 * conversation". Seen with the real drafter on invented text: a mixer tap and a TV mount came back
 * as the tap's line alone, its headline still promising both. Invented jobs.
 */
describe('every job the customer described is on the draft', () => {
  const TAP_AND_TV = [
    { lineKey: 'line_1', title: 'Replace kitchen mixer tap', category: 'plumbing_minor' },
    { lineKey: 'line_2', title: 'Mount 55 inch TV on living room wall', category: 'tv_mounting' },
  ];
  const TAP: QuoteAgentOutput['lines'][number] = {
    line_key: 'line_1',
    description: 'Replace kitchen mixer tap',
    hours: 1.5,
    materials: [{ ref: 'sku:mixer-tap-chrome', quantity: 1 }],
    confidence: 0.8,
    category: 'plumbing_minor',
    not_included: [],
    assumptions: [],
  };
  const TV: QuoteAgentOutput['lines'][number] = {
    line_key: 'line_2',
    description: 'Mount customer-supplied 55 inch TV',
    hours: 1.5,
    materials: [],
    confidence: 0.8,
    category: 'tv_mounting',
    not_included: [],
    assumptions: ['The customer has the bracket'],
  };
  const TAP_ONLY: QuoteAgentOutput = {
    lines: [TAP],
    open_questions: [],
    no_catalogue_match: [],
    explanation: 'We will replace your kitchen mixer tap and mount your 55 inch TV on the living room wall.',
    headline: 'Tap swapped and TV mounted',
    job_top_line: 'Kitchen mixer tap replaced and 55 inch TV wall mounted',
  };

  it('asks again, naming the job its answer left out, and drafts every job', async () => {
    const answers = [TAP_ONLY, { ...TAP_ONLY, lines: [TAP, TV] }];
    const client = new FakeModelClient({ specialist: () => answers.shift()! });
    const run = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null, intakeLines: TAP_AND_TV },
      tools(),
      client,
    );
    expect(client.calls).toHaveLength(2);
    expect(client.calls[1]!.user).toContain(
      'Your last answer left out work the customer described: line_2 "Mount 55 inch TV on living room wall".',
    );
    expect(run.error).toBeUndefined();
    expect(run.draft!.lines.map((line) => [line.lineKey, line.description])).toEqual([
      ['line_1', 'Replace kitchen mixer tap'],
      ['line_2', 'Mount customer-supplied 55 inch TV'],
    ]);
  });

  it('drafts nothing when the second answer leaves the job out too', async () => {
    const client = new FakeModelClient({ specialist: () => TAP_ONLY });
    const run = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null, intakeLines: TAP_AND_TV },
      tools(),
      client,
    );
    expect(client.calls).toHaveLength(2);
    expect(run.draft).toBeNull();
    expect(run.error).toBe('the answer left out a job the customer described');
  });

  // The drafter is told a TV mount is one line that holds its cable work: that is not a job left out.
  it('takes the TV mount line as holding the cable job the customer described beside it', async () => {
    const client = new FakeModelClient({
      specialist: () => ({
        ...TAP_ONLY,
        lines: [TAP, { ...TV, assumptions: ['Cables hidden in surface trunking'] }],
      }),
    });
    const run = await runQuoteAgent(
      {
        brief: {},
        handyman: 'party:h',
        address: null,
        intakeLines: [
          ...TAP_AND_TV,
          { lineKey: 'line_3', title: 'Hide the cables in trunking', category: 'tv_mounting' },
        ],
      },
      tools(),
      client,
    );
    expect(client.calls).toHaveLength(1);
    expect(run.draft!.lines.map((line) => line.lineKey)).toEqual(['line_1', 'line_2']);
  });

  // HAO-536: on a re-price the tap line kept from the sent quote shares the word "tap" with the outside
  // tap she added, but it is not that job's line.
  it('does not take a kept line for the line of a job added of the same kind', async () => {
    const intakeLines = [
      { lineKey: 'line_1', title: 'Replace kitchen mixer tap', category: 'plumbing_minor' },
      { lineKey: 'line_2', title: 'Fit an outside tap in the garden', category: 'plumbing_minor' },
    ];
    const answers = [
      TAP_ONLY,
      { ...TAP_ONLY, lines: [TAP, { ...TAP, line_key: 'line_2', description: 'Fit outside garden tap' }] },
    ];
    const client = new FakeModelClient({ specialist: () => answers.shift()! });
    const run = await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null, intakeLines, standingKeys: ['line_1'] },
      tools(),
      client,
    );
    expect(client.calls).toHaveLength(2);
    expect(client.calls[1]!.user).toContain(
      'left out work the customer described: line_2 "Fit an outside tap in the garden".',
    );
    expect(run.draft!.lines.map((line) => line.lineKey)).toEqual(['line_1', 'line_2']);
  });
});

/**
 * The founder's pricing decisions of November 2026, as a draft is settled in code: a TV mount's cable
 * work and bracket sit on the TV line, counted items are the time for one times the count, a line
 * saying we supply materials carries their cost or is asked about, and words that settle a category
 * do. Invented jobs.
 */
describe('the pricing rules a draft is settled by', () => {
  type Line = QuoteAgentOutput['lines'][number];
  const line = (description: string, category: string, hours: number, more: Partial<Line> = {}): Line => ({
    line_key: null,
    description,
    category,
    hours,
    materials: [],
    confidence: 0.9,
    assumptions: [],
    not_included: [],
    ...more,
  });
  const answer = (lines: Line[], gaps: QuoteAgentOutput['no_catalogue_match'] = []): QuoteAgentOutput => ({
    lines,
    open_questions: [],
    no_catalogue_match: gaps,
    explanation: '',
  });
  const FIXINGS = { ref: 'sku:wall-fixings', name: 'Wall fixings, pack', unit: 'item', unitCostPence: 400 };

  it('puts a TV mount’s cable work and bracket on the TV line, with all they carry', () => {
    const settled = settleDraft(
      answer(
        [
          line('Wall mount 55in TV', 'tv_mounting', 1, {
            materials: [{ ref: FIXINGS.ref, quantity: 1 }],
            confidence: 0.9,
            assumptions: ['The wall is brick'],
            scope_steps: ['Mount: fix the bracket level and hang the TV'],
          }),
          line('Hide TV cables in trunking', 'general_fixing', 0.5, {
            materials: [{ ref: FIXINGS.ref, quantity: 1 }],
            confidence: 0.7,
            assumptions: ['A socket is already behind the TV'],
            not_included: ['New sockets'],
            scope_steps: ['Cables: clip the trunking to the wall'],
          }),
          line('Supply a tilting bracket', 'tv_mounting', 0.25),
        ],
        [
          {
            line: 'Hide TV cables in trunking',
            material: 'cable trunking',
            quantity: 1,
            estimated_unit_cost_pence: 900,
          },
          {
            line: 'Supply a tilting bracket',
            material: 'tilting TV bracket',
            quantity: 1,
            estimated_unit_cost_pence: 2500,
          },
        ],
      ),
      [FIXINGS],
      null,
    );
    expect(settled.lines).toHaveLength(1);
    expect(settled.lines[0]).toMatchObject({
      lineKey: 'line-1',
      foldedKeys: ['line-2', 'line-3'],
      description: 'Wall mount 55in TV; hide TV cables in trunking; supply a tilting bracket',
      category: 'tv_mounting',
      minutes: 105,
      // The cables' half hour is charged on top of the mount; the bracket is the mount's own.
      extraMinutes: 30,
      hours: 1.75,
      quantity: 1.75,
      confidence: 0.7,
      materials: [{ ref: 'sku:wall-fixings', quantity: 2 }],
      allowances: [
        { name: 'cable trunking', quantity: 1, unitCostPence: 900 },
        { name: 'tilting TV bracket', quantity: 1, unitCostPence: 2500 },
      ],
      unresolved: null,
      assumptions: ['The wall is brick', 'A socket is already behind the TV'],
      notIncluded: ['New sockets'],
      scopeSteps: ['Mount: fix the bracket level and hang the TV', 'Cables: clip the trunking to the wall'],
    });
  });

  it('gives the TV line the skills of the cable work folded into it', () => {
    const settled = settleDraft(
      answer([
        line('Wall mount 55in TV', 'tv_mounting', 1, { subcategory: 'tv_bracket' }),
        line('Hide TV cables in trunking', 'tv_mounting', 0.5, { subcategory: 'tv_cables' }),
      ]),
      [],
      null,
    );
    expect(settled.lines).toHaveLength(1);
    expect(settled.lines[0]!.subcategories).toEqual(['tv_bracket', 'tv_cables']);
    // Folded work that names no skill makes the mount the whole category, the wider reading.
    const wider = settleDraft(
      answer([
        line('Wall mount 55in TV', 'tv_mounting', 1, { subcategory: 'tv_bracket' }),
        line('Hide TV cables in trunking', 'tv_mounting', 0.5),
      ]),
      [],
      null,
    );
    expect(wider.lines[0]!.subcategories).toEqual([]);
    // Cable work filed to another trade never puts that trade's skill on the mount: the whole category stands.
    const elsewhere = settleDraft(
      answer([
        line('Wall mount 55in TV', 'tv_mounting', 1, { subcategory: 'tv_bracket' }),
        line('Hide TV cables in trunking', 'electrical_minor', 0.5, { subcategory: 'sockets_switches' }),
      ]),
      [],
      null,
    );
    expect(elsewhere.lines).toHaveLength(1);
    expect(elsewhere.lines[0]!.subcategories).toEqual([]);
  });

  // Either-or quote lines: the customer keeps one mount, and the cable work goes whichever it is.
  it('puts a mount’s extras on both of its either-or options', () => {
    const settled = settleDraft(
      answer([
        line('Wall mount TV on a tilting bracket', 'tv_mounting', 1, {
          instead_of: 'Wall mount TV on a flat bracket',
        }),
        line('Wall mount TV on a flat bracket', 'tv_mounting', 1),
        line('Hide TV cables in trunking', 'general_fixing', 0.5, {
          materials: [{ ref: FIXINGS.ref, quantity: 1 }],
        }),
        line('Tidy TV cables behind the unit', 'general_fixing', 0.25, {
          materials: [{ ref: FIXINGS.ref, quantity: 1 }],
        }),
      ]),
      [FIXINGS],
      null,
    );
    expect(
      settled.lines.map((l) => [l.lineKey, l.insteadOf, l.minutes, l.extraMinutes, l.materials]),
    ).toEqual([
      ['line-1', 'line-2', 105, 45, [{ ref: FIXINGS.ref, quantity: 2 }]],
      ['line-2', undefined, 105, 45, [{ ref: FIXINGS.ref, quantity: 2 }]],
    ]);
  });

  it('keeps cable work offered either way as its own either-or lines', () => {
    const settled = settleDraft(
      answer([
        line('Wall mount 55in TV', 'tv_mounting', 1),
        line('Hide TV cables in trunking', 'general_fixing', 0.5),
        line('Chase TV cables into the wall', 'general_fixing', 2, {
          instead_of: 'Hide TV cables in trunking',
        }),
      ]),
      [],
      null,
    );
    expect(settled.lines.map((l) => [l.description, l.insteadOf, l.minutes])).toEqual([
      ['Wall mount 55in TV', undefined, 60],
      ['Hide TV cables in trunking', undefined, 30],
      ['Chase TV cables into the wall', 'line-2', 120],
    ]);
  });

  // The captain's choice at review: cable time is charged on top of a mount's £120.
  it.each([
    ['the model’s own figure on a one-line mount', 'Wall mount TV and hide cables', 'tv_mounting', 30, 30],
    ['nothing on a line that mounts no TV', 'Hide TV cables in trunking', 'tv_mounting', 30, undefined],
    ['nothing on a line of another trade', 'Fit a new kitchen tap', 'plumbing_minor', 30, undefined],
    ['no more than leaves the mount a quarter hour', 'Wall mount 55in TV', 'tv_mounting', 600, 75],
  ])('records as a mount’s extra time %s', (_, description, category, said, kept) => {
    const [only] = settleDraft(
      answer([line(description, category, 1.5, { extra_minutes: said })]),
      [],
      null,
    ).lines;
    expect(only?.extraMinutes).toBe(kept);
  });

  it.each([
    ['keeps the earlier draft’s extra time where a redraft says nothing of it', null, 30],
    ['drops it where the redraft says there is none now', 0, undefined],
  ])('%s', (_, said, kept) => {
    const prior = {
      versionNo: 1,
      openQuestions: [],
      clarification: null,
      lines: [
        {
          lineKey: 'line-1',
          description: 'Wall mount TV and hide cables',
          category: 'tv_mounting' as const,
          hours: 1.5,
          extraMinutes: 30,
          materials: [],
        },
      ],
    };
    const [only] = settleDraft(
      answer([
        line('Wall mount TV and hide cables', 'tv_mounting', 1.5, {
          line_key: 'line-1',
          extra_minutes: said,
        }),
      ]),
      [],
      prior,
    ).lines;
    expect(only?.extraMinutes).toBe(kept);
  });

  it('charges cable work once where a redraft lists it again as its own line', () => {
    const prior = {
      versionNo: 1,
      openQuestions: [],
      clarification: null,
      lines: [
        {
          lineKey: 'line-1',
          description: 'Wall mount TV; hide TV cables',
          category: 'tv_mounting' as const,
          hours: 1.5,
          extraMinutes: 30,
          materials: [],
        },
      ],
    };
    const settled = settleDraft(
      answer([
        line('Wall mount TV', 'tv_mounting', 1, { line_key: 'line-1' }),
        line('Hide TV cables in trunking', 'tv_mounting', 0.5),
      ]),
      [],
      prior,
    );
    expect(settled.lines.map((l) => [l.minutes, l.extraMinutes])).toEqual([[90, 30]]);
  });

  // The founder, 4 Dec 2026: Ben's price stays on a job a change left alone. The answer is a real
  // drafter's to "There are actually two TVs to mount now", which says nothing of the cables.
  type Names = [quoted: string, redrafted: string];
  const reworded: Names = ['Cable trunking, white', '2m white cable trunking'];
  it.each<[string, Partial<Line>, Names, boolean, string[], boolean | undefined]>([
    [
      'unchanged on the quoted time and parts, though called changed',
      {},
      reworded,
      false,
      ['mount', 'cables'],
      true,
    ],
    [
      'unchanged where the rewording adds a counting word',
      {},
      ['Cable trunking, white', 'White cable trunking, 2m length'],
      false,
      ['mount', 'cables'],
      true,
    ],
    ['changed where its time moved', { hours: 1 }, reworded, false, ['mount', 'cables'], undefined],
    ['changed where she now supplies its part', {}, reworded, true, ['mount', 'cables'], undefined],
    [
      'changed where its part is another one',
      {},
      ['Cable trunking, white', '2m brushed brass cable trunking'],
      false,
      ['mount', 'cables'],
      undefined,
    ],
    [
      'changed where its part is another size',
      {},
      ['Cable trunking, white, 2m', '3m white cable trunking'],
      false,
      ['mount', 'cables'],
      undefined,
    ],
    ['changed where the reading named the job afresh', {}, reworded, false, ['mount'], undefined],
  ])(
    'keeps a quoted cable job on its own line, %s',
    (_, said, [quoted, material], hers, leftAlone, unchanged) => {
      const quotedLine = { materials: [], category: 'general_fixing' as const };
      const prior: PriorAttempt = {
        versionNo: 2,
        openQuestions: [],
        clarification: null,
        lines: [
          { ...quotedLine, lineKey: 'mount', description: 'Mount a TV on the living room wall', hours: 1 },
          {
            ...quotedLine,
            lineKey: 'cables',
            description: 'Hide the TV cables in trunking',
            hours: 0.5,
            allowances: [{ name: quoted, quantity: 2 }],
          },
        ],
      };
      const settled = settleDraft(
        answer(
          [
            line('Mount a TV on the living room wall', 'tv_mounting', 1, {
              line_key: 'mount',
              unchanged: true,
            }),
            line('Mount a TV on the bedroom wall', 'tv_mounting', 1),
            line('Fit trunking to hide TV cables', 'electrical_minor', 0.5, {
              line_key: 'cables',
              unchanged: false,
              ...said,
            }),
          ],
          [
            {
              line: 'Fit trunking to hide TV cables',
              material,
              quantity: 2,
              ...(hers ? { customer_supplies: true } : { estimated_unit_cost_pence: 600 }),
            },
          ],
        ),
        [],
        prior,
        [],
        [],
        leftAlone,
      );
      expect(settled.lines.map((l) => [l.lineKey, l.unchanged])).toEqual([
        ['mount', true],
        ['line-1', undefined],
        ['cables', unchanged],
      ]);
    },
  );

  it('keeps a new socket behind the TV as its own line', () => {
    const settled = settleDraft(
      answer([
        line('Wall mount 55in TV', 'tv_mounting', 1),
        line('Fit a new socket behind the TV', 'electrical_minor', 1),
      ]),
      [],
      null,
    );
    expect(settled.lines.map((l) => l.description)).toEqual([
      'Wall mount 55in TV',
      'Fit a new socket behind the TV',
    ]);
  });

  it('prices counted items as the time for one times the count, not the model’s own total', () => {
    const [chairs] = settleDraft(
      answer([line('Assemble dining chairs', 'flat_pack', 1, { item_count: 6, minutes_each: 25 })]),
      [],
      null,
    ).lines;
    expect(chairs).toMatchObject({ unitCount: 6, minutes: 150, hours: 2.5, quantity: 2.5 });
  });

  it('takes the intake’s count, or the earlier draft’s, where the model gives none', () => {
    const output = answer([
      line('Assemble dining chairs', 'flat_pack', 1, { line_key: 'c', minutes_each: 25 }),
    ]);
    const intake = [{ lineKey: 'c', title: 'Assemble dining chairs', quantity: 6 }];
    const earlier: PriorAttempt = {
      versionNo: 1,
      lines: [
        { lineKey: 'c', description: 'Assemble dining chairs', hours: 1.75, quantity: 4, materials: [] },
      ],
      openQuestions: [],
      clarification: null,
    };
    expect(settleDraft(output, [], null, intake).lines[0]).toMatchObject({ unitCount: 6, minutes: 150 });
    expect(settleDraft(output, [], earlier).lines[0]).toMatchObject({ unitCount: 4, minutes: 100 });
    // The intake reads the work as it now stands; the earlier draft's count is older.
    expect(settleDraft(output, [], earlier, intake).lines[0]).toMatchObject({ unitCount: 6 });
    // A count the model gives is the latest reading of all.
    const recounted = answer([{ ...output.lines[0]!, item_count: 8 }]);
    expect(settleDraft(recounted, [], earlier, intake).lines[0]).toMatchObject({
      unitCount: 8,
      minutes: 200,
    });
  });

  it('keeps the line’s time where there is no time for one item, and counts no single item', () => {
    const settled = settleDraft(
      answer([
        line('Assemble dining chairs', 'flat_pack', 2, { item_count: 6 }),
        line('Assemble a wardrobe', 'flat_pack', 1.5, { item_count: 1, minutes_each: 25 }),
      ]),
      [],
      null,
    );
    expect(settled.lines.map((l) => [l.unitCount, l.minutes])).toEqual([
      [6, 120],
      [null, 90],
    ]);
  });

  it('asks what materials cost on a line that says we supply them and charges none', () => {
    const settled = settleDraft(
      answer([line('Supply and fit a new door handle', 'door_fitting', 0.5)]),
      [],
      null,
    );
    expect(settled.lines[0]!.unresolved).toBe('Says we supply materials, and none is priced');
    expect(settled.openQuestions).toEqual([
      {
        question:
          '"Supply and fit a new door handle" says we supply materials: which, and what do they cost?',
        impact: 'medium',
        field: null,
      },
    ]);
  });

  it('reads that we supply them from the customer’s job as the intake described it', () => {
    const settled = settleDraft(
      answer([line('Refit floorboards', 'carpentry', 3, { line_key: 'f' })]),
      [],
      null,
      [{ lineKey: 'f', title: 'Refit floorboards', detail: 'We supply the replacement boards' }],
    );
    expect(settled.lines[0]!.unresolved).toBe('Says we supply materials, and none is priced');
  });

  it('asks nothing where the material is charged, from the price list or as an estimate', () => {
    const settled = settleDraft(
      answer(
        [
          line('Supply and fit a shelf', 'shelving', 0.5, { materials: [{ ref: FIXINGS.ref, quantity: 1 }] }),
          line('Supply and fit a new door handle', 'door_fitting', 0.5),
        ],
        [
          {
            line: 'Supply and fit a new door handle',
            material: 'door handle',
            quantity: 1,
            estimated_unit_cost_pence: 1200,
          },
        ],
      ),
      [FIXINGS],
      null,
    );
    expect(settled.lines.map((l) => l.unresolved)).toEqual([null, null]);
    // The one question is the estimate's own.
    expect(settled.openQuestions.map((q) => q.impact)).toEqual(['low']);
  });

  it('settles the category the words decide, over the intake’s and the model’s', () => {
    const settled = settleDraft(
      answer([
        line('Replace the battery smoke alarm', 'electrical_minor', 0.25, { line_key: 'a' }),
        line('Refit loose floorboards', 'general_fixing', 2),
        line('Wall mount 55in TV', 'other', 1),
      ]),
      [],
      null,
      [{ lineKey: 'a', title: 'Replace smoke alarm', category: 'electrical_minor' }],
    );
    expect(settled.lines.map((l) => l.category)).toEqual(['general_fixing', 'carpentry', 'tv_mounting']);
  });
});

it('keeps estimation input, scope, materials, dates and money invariant under presentation swaps', async () => {
  const { PresentationDirectives } = await import('@handy-os/contracts');
  const prompts: string[] = [];
  const client = new FakeModelClient({
    specialist: ({ user }) => {
      prompts.push(user);
      return ANSWER;
    },
  });
  const base = {
    brief: { category: 'tap_replacement', tap_type: 'mixer' },
    handyman: 'party:h',
    address: 'NG9 1AA',
  };
  const standard = PresentationDirectives.parse({
    version: 1,
    pictureVersion: 0,
    leadWith: 'standard',
    detail: 'standard',
    tone: 'plain',
    channel: 'current',
    showProof: [],
    concernAnswers: [],
    payerNote: 'none',
    evidenceIds: [],
  });
  const a = (await runQuoteAgent({ ...base, presentation: standard }, tools(), client)).draft!;
  const b = (
    await runQuoteAgent(
      {
        ...base,
        presentation: {
          ...standard,
          pictureVersion: 3,
          leadWith: 'scope_certainty',
          detail: 'concise',
          tone: 'reassuring',
          payerNote: 'confirm_payer',
          evidenceIds: ['e1'],
        },
      },
      tools(),
      client,
    )
  ).draft!;
  expect(prompts[0]).toBe(prompts[1]);
  expect(b.headline).toBe('Your work, clearly set out');
  expect(b.lines).toEqual(a.lines);
  expect(b.openQuestions).toEqual(a.openQuestions);
  expect(b.explanation).toEqual(a.explanation);
  expect(b.flexDates).toEqual(a.flexDates);
  expect(previewQuotePrice(b)).toEqual(previewQuotePrice(a));
});

/**
 * The goal: "a part the handyman says he will supply is charged for". His words are the video
 * readings from the trial of extra-work pricing on invented footage, where the real model marked the
 * first two parts as the customer's.
 */
describe('who supplies a part on found work', () => {
  it.each([
    ['I’d be supplying the grout white.', false],
    ["Said: that'll be a new mixer tap, I'll supply it.", false],
    ["Said: I haven't got any on the van so I need to get them.", false],
    [
      "Said: The customer's already bought the new one, it's here in the box, so there's nothing for me to supply.",
      true,
    ],
    ["Said: They want three now. They've already got the third one here.", true],
  ])('is settled by his words: %s', async (words, theirs) => {
    const output: QuoteAgentOutput = {
      ...ANSWER,
      lines: [
        {
          ...ANSWER.lines[0]!,
          materials: [{ ref: 'sku:mixer-tap-chrome', quantity: 1, customer_supplies: true }],
          assumptions: ['Customer supplies the new mixer tap', 'Isolation valves work'],
        },
      ],
      no_catalogue_match: [],
      open_questions: [],
    };
    const run = await runQuoteAgent(
      {
        brief: { category: 'plumbing_minor' },
        handyman: 'party:h',
        address: null,
        tiers: [],
        foundWork: { description: words, agreed: [] },
      },
      tools(),
      new FakeModelClient({ specialist: () => output }),
    );
    const [line] = run.draft!.lines;
    expect(line!.materials.map((material) => material.customerSupplies ?? false)).toEqual([theirs]);
    expect(line!.assumptions).toEqual(
      theirs ? ['Customer supplies the new mixer tap', 'Isolation valves work'] : ['Isolation valves work'],
    );
  });
});
