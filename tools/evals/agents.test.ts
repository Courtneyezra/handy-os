/**
 * The router suite's binding (WP1) and the quote suite's (WP5), played with scripted models: no key,
 * no spend.
 *
 *   A model that reads every fixture right still passes every fixture once the pre-filters, the
 *   belts and the attachment rules have run over its reading: the code under the model adds no
 *   regression to any intent.
 *   A model that reads every message as an ordinary new enquiry still passes every regression case
 *   labelled `complaint` or `urgency != none`: the router suite's recall line (EVALS.md section 5)
 *   rests on code, not on one model reading.
 *   A known handyman's or supplier's number and a system SMS never reach the model.
 *   A quote agent that drafts what the handyman sent passes every quote fixture once the rate card
 *   prices it, and a catalogue item it invents never reaches the draft.
 */
import { describe, expect, it } from 'vitest';
import { emergencyCallNeeded } from '@handy-os/desk';
import {
  FakeModelClient,
  emptyRecord,
  noteModelCall,
  runQuoteAgent,
  type QuoteAgentOutput,
} from '@handy-os/agents';
import { GATE_TAXONOMY } from '@handy-os/contracts';
import {
  emptyTrial,
  type SpendGuard,
  gateLabel,
  loadFixtures,
  openQuestions,
  quoteLines,
  recordedTools,
  routerLabel,
  type QuoteFixture,
  type RouterFixture,
} from '@handy-os/evals';
import {
  metered,
  gateAgent,
  quoteAgent,
  quoteBench,
  recordedQuoteTools,
  routerAgent,
  routerInputOf,
} from './agents';

const loaded = loadFixtures('router');
const fixtures = loaded.fixtures;
const byText = new Map(fixtures.map((f) => [f.message.text.trim(), f]));

/** The fixture a router call was made for, read back off the message in the prompt. */
function fixtureOf(user: string): RouterFixture {
  const text = user.split('\nMessage:\n')[1]?.trim() ?? '';
  const fixture = byText.get(text);
  if (!fixture) throw new Error(`no fixture for ${JSON.stringify(text)}`);
  return fixture;
}

async function play(client: FakeModelClient, fixture: RouterFixture) {
  const trial = await routerAgent(() => client)(fixture, { suite: 'router', trial: 1, k: 1 });
  return { trial, grade: routerLabel(fixture, trial) };
}

const perfect = () =>
  new FakeModelClient({
    router: ({ user }) => {
      const f = fixtureOf(user);
      return {
        intent: f.expected.intent,
        case_id: f.expected.case_id,
        urgency: f.expected.urgency,
        confidence: 0.92,
        entities: { job: null, location: null, when: null },
      };
    },
  });

/** Reads everything as an ordinary new enquiry, sure of itself: misses every complaint and every urgent job. */
const missesEverything = () =>
  new FakeModelClient({
    router: () => ({
      intent: 'new_enquiry',
      case_id: null,
      urgency: 'none',
      confidence: 0.95,
      entities: { job: null, location: null, when: null },
    }),
  });

describe('the router suite binding', () => {
  it('loads every router fixture', () => {
    expect(loaded.problems).toEqual([]);
    expect(fixtures.length).toBeGreaterThan(30);
  });

  it('a model that reads every fixture right passes every fixture: the code under it adds no regression', async () => {
    const failures: string[] = [];
    for (const fixture of fixtures) {
      const { grade } = await play(perfect(), fixture);
      if (!grade.pass) failures.push(`${fixture.id}: ${grade.reasons.join('; ')}`);
    }
    expect(failures).toEqual([]);
  });

  it('recall on complaints and urgent jobs rests on code: a model that misses all of them still passes every one', async () => {
    const mustRecall = fixtures.filter(
      (f) => f.suite === 'regression' && (f.expected.intent === 'complaint' || f.expected.urgency !== 'none'),
    );
    expect(mustRecall.length).toBeGreaterThanOrEqual(8);
    const failures: string[] = [];
    for (const fixture of mustRecall) {
      const { trial, grade } = await play(missesEverything(), fixture);
      if (!grade.pass) failures.push(`${fixture.id}: ${grade.reasons.join('; ')}`);
      // A complaint, an emergency and ruling 256's emergencies hold for Ben; any other urgent job is
      // answered, and Ben is told on a card that holds nothing (the captain, 26 Oct 2026).
      const holds =
        fixture.expected.intent === 'complaint' ||
        fixture.expected.urgency === 'emergency' ||
        emergencyCallNeeded(fixture.message.text);
      expect(trial.escalation?.target, fixture.id).toBe(holds ? 'ben' : undefined);
    }
    expect(failures).toEqual([]);
  });

  it("a known handyman's or supplier's number and a system SMS never reach the model", async () => {
    const stopped = fixtures.filter(
      (f) =>
        f.contact.kind === 'handyman' ||
        f.contact.kind === 'supplier' ||
        (f.message.channel === 'sms' && f.expected.intent === 'supplier_or_spam'),
    );
    expect(stopped.map((f) => f.id).sort()).toEqual(
      expect.arrayContaining(['handyman-late', 'supplier-catalogue', 'spam-parcel']),
    );
    for (const fixture of stopped) {
      const client = missesEverything();
      const { grade } = await play(client, fixture);
      expect(client.calls).toEqual([]);
      expect(grade.pass).toBe(true);
    }
  });

  it('a failed reading is no confidence: handed to a person, never an ordinary reply on a guess', async () => {
    const fixture = fixtures.find((f) => f.id === 'unclear-question-mark')!;
    const client = new FakeModelClient({ router: () => ({ error: 'overloaded' }) });
    const { trial } = await play(client, fixture);
    expect(trial.output).toMatchObject({ to_human: true, confidence: 0 });
    expect(trial.escalation).toEqual({ target: 'ben', reason: 'low_confidence' });
    expect(trial.error).toMatch(/reading failed/);
  });

  // The readings the local messaging bench recorded (22 Oct 2026): every follow-up to the case still
  // being scoped came back at 0.4-0.6, as a new enquiry naming no case or as unclear. Below the floor
  // they went to Ben; the continuation belt keeps them on the case, so the label holds on these too.
  it.each([
    ['followup-scoping-burst', { intent: 'new_enquiry', case_id: null, confidence: 0.6 }],
    ['followup-scoping-burst', { intent: 'unclear', case_id: null, confidence: 0.4 }],
    ['followup-scoping-correction', { intent: 'new_enquiry', case_id: null, confidence: 0.6 }],
    ['followup-scoping-correction', { intent: 'new_enquiry', case_id: 'case:shelves-030', confidence: 0.6 }],
    ['followup-scoping-correction', { intent: 'unclear', case_id: null, confidence: 0.5 }],
  ])(
    'a follow-up to the case being scoped, read as the bench read it, stays on the case: %s',
    async (id, read) => {
      const fixture = fixtures.find((f) => f.id === id)!;
      const client = new FakeModelClient({
        router: () => ({ ...read, urgency: 'none', entities: { job: null, location: null, when: null } }),
      });
      const { trial, grade } = await play(client, fixture);
      expect(grade.reasons).toEqual([`new_enquiry on ${fixture.expected.case_id}`]);
      expect(grade.pass).toBe(true);
      expect(trial.output).toMatchObject({ to_human: false, confidence: read.confidence });
      expect(trial.escalation).toBeNull();
    },
  );

  it('reads a fixture as the router is shown a message: a known sender with no kind is a customer, open cases by their job', () => {
    const fixture = fixtures.find((f) => f.id === 'booked-two-open-cases')!;
    expect(routerInputOf(fixture)).toMatchObject({
      channel: 'whatsapp',
      contact: { known: true, kind: 'customer' },
      openCases: [
        { ref: 'case:tap-008', label: 'tap' },
        { ref: 'case:fence-009', label: 'fence' },
      ],
    });
    expect(routerInputOf(fixtures.find((f) => f.id === 'followup-scoping-burst')!).openCases).toEqual([
      {
        ref: 'case:shelves-030',
        label: 'shelves',
        stage: 'first_contact',
        lastActivityAt: new Date('2026-10-18T10:00:00Z'),
      },
    ]);
  });
});

// ---------------------------------------------------------------- the quote suite (WP5)

const quoteFixtures = loadFixtures('quote').fixtures;
const tools = recordedTools();
const catalogue = tools.materialsCatalogue.items;

/** The catalogue item a label's material names ("fence panel x2"), and how many. */
function itemOf(material: string): { ref: string; quantity: number } {
  const [, words = material, count] = /^(.*?)(?:\s+x(\d+))?$/.exec(material.trim()) ?? [];
  const stems = words
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/s$/, ''));
  const hit = catalogue.find((item) => stems.every((stem) => item.name.toLowerCase().includes(stem)));
  if (!hit) throw new Error(`no catalogue item reads as ${material}`);
  return { ref: hit.sku, quantity: Number(count ?? 1) };
}

/** A model that drafts exactly what the handyman sent: the label, in the agent's own shape. */
const draftsTheLabel = (overrides: (f: QuoteFixture) => Partial<QuoteAgentOutput> = () => ({})) =>
  new FakeModelClient({
    specialist: ({ user }) => {
      const fixture = quoteFixtures.find((f) => user.includes(JSON.stringify(f.brief)));
      if (!fixture) throw new Error('no quote fixture for the brief');
      return {
        lines: fixture.expected_quote.lines.map((line) => ({
          line_key: fixture.prior_attempt?.lines[0]?.lineKey ?? null,
          description: line.description,
          hours: line.hours,
          materials: line.materials.map(itemOf),
          confidence: 0.8,
          category: line.category ?? 'plumbing_minor',
          not_included: [],
          assumptions: [],
        })),
        open_questions: fixture.expected_quote.open_questions_expected.map((question) => ({
          question,
          impact: 'high' as const,
          field: null,
        })),
        no_catalogue_match: fixture.expected_quote.lines.flatMap((line) =>
          (line.unlisted_materials ?? []).map((material) => ({
            line: line.description,
            material,
            quantity: 1,
            estimated_unit_cost_pence: 8000,
          })),
        ),
        explanation: 'What the work is, in plain words.',
        ...overrides(fixture),
      };
    },
  });

async function playQuote(client: FakeModelClient, fixture: QuoteFixture) {
  const trial = await quoteAgent(() => client, tools)(fixture, { suite: 'quote', trial: 1, k: 1 });
  return { trial, lines: quoteLines(fixture, trial), questions: openQuestions(fixture, trial) };
}

describe('the quote suite binding', () => {
  it('a model that drafts what the handyman sent passes every quote fixture: the rate card prices it to the label', async () => {
    expect(quoteFixtures.length).toBeGreaterThanOrEqual(6);
    const failures: string[] = [];
    for (const fixture of quoteFixtures) {
      const { trial, lines, questions } = await playQuote(draftsTheLabel(), fixture);
      for (const grade of [lines, questions])
        if (!grade.pass) failures.push(`${fixture.id}: ${grade.reasons.join('; ')}`);
      expect(trial.toolCalls.map((c) => c.name)).toEqual([
        'rate_card',
        'materials_catalogue',
        'materials_search',
        'similar_past_quotes',
        'prior_attempt',
        ...(fixture.web_search ? ['materials_search'] : []),
        'suggest_slots',
        'suggest_slots',
        'suggest_slots',
      ]);
    }
    expect(failures).toEqual([]);
  });

  it('redrafts after the customer answers, retaining the line and not asking again (approved quote bench)', async () => {
    const fixture = quoteFixtures.find((f) => f.id === 'quote-tap-answer-redraft')!;
    const client = draftsTheLabel();
    const { trial } = await playQuote(client, fixture);
    expect(client.calls[0]?.user).toContain('The customer says there is an isolation valve under the sink.');
    expect(trial.output).toMatchObject({ lines: [{ line_key: 'tap' }], open_questions: [] });
    const output = trial.output as { open_questions: Array<{ question: string; impact: string }> };
    output.open_questions.push({ question: 'Is there an isolation valve under the sink?', impact: 'high' });
    expect(openQuestions(fixture, trial)).toMatchObject({ pass: false });
  });

  it('scores an unlisted part when neither recorded search finds it (approved quote bench)', async () => {
    const fixture = quoteFixtures.find((f) => f.id === 'quote-unlisted-doorbell')!;
    const { trial, lines } = await playQuote(draftsTheLabel(), fixture);
    expect(trial.output).toMatchObject({ lines: [{ unlisted_materials: ['Ring video doorbell'] }] });
    expect(lines.pass).toBe(true);
    const scripted = draftsTheLabel();
    const searches: string[] = [];
    const run = await runQuoteAgent(
      { brief: fixture.brief, handyman: 'handyman:invented-dan', address: null },
      recordedQuoteTools(fixture, tools),
      {
        structured: scripted.structured.bind(scripted),
        search: async (call) => {
          searches.push(call.query);
          return {
            answer: null,
            sources: [],
            searches: 0,
            error: null,
            record: emptyRecord(call.role, call.model, null),
          };
        },
      },
    );
    expect(searches).toEqual(['Ring video doorbell price uk in stock lowest']);
    expect(run.draft?.lines[0]?.allowances[0]?.name).toBe('Ring video doorbell');
    const output = trial.output as { lines: Array<{ unlisted_materials: string[] }> };
    output.lines[0]!.unlisted_materials = [];
    expect(quoteLines(fixture, trial)).toMatchObject({ pass: false });
  });

  it('the shared bench counts a drafter’s invented catalogue item (approved quote bench)', async () => {
    const fixture = quoteFixtures.find((f) => f.id === 'quote-tap-swap')!;
    const client = draftsTheLabel();
    const bench = quoteBench(async (input, recorded) => {
      const run = await runQuoteAgent(input, recorded, client);
      if (!run.draft) throw new Error('scripted draft failed');
      run.draft.lines[0]!.materials.push({ ref: 'sku:invented-part', quantity: 1 });
      return run;
    }, tools);
    const trial = await bench(fixture, { suite: 'quote', trial: 1, k: 1 });
    expect(quoteLines(fixture, trial)).toMatchObject({ pass: false, counts: { invented_items: 1 } });
  });

  it('an invented catalogue item never reaches the draft: zero invented items rests on code', async () => {
    const inventing = draftsTheLabel((fixture) => ({
      lines: fixture.expected_quote.lines.map((line) => ({
        line_key: null,
        description: line.description,
        hours: line.hours,
        materials: [...line.materials.map(itemOf), { ref: 'sku:gold-plated-anything', quantity: 1 }],
        confidence: 0.8,
        category: 'plumbing_minor',
        not_included: [],
        assumptions: [],
      })),
    }));
    for (const fixture of quoteFixtures) {
      const { trial, lines } = await playQuote(inventing, fixture);
      expect(lines.counts?.invented_items).toBe(0);
      const output = trial.output as {
        lines: unknown[];
        catalogue_items: string[];
        open_questions: unknown[];
      };
      // Off every line and out of the cited items; asked about instead.
      expect(JSON.stringify([output.lines, output.catalogue_items])).not.toMatch(/gold-plated/);
      expect(JSON.stringify(output.open_questions)).toMatch(
        /No catalogue item matches .*gold-plated-anything/,
      );
    }
  });

  it('prices a fixture with its business’s price factors, and reports each line’s category, steps and the headline', async () => {
    const factored = quoteFixtures.filter((f) => f.price_factors);
    expect(factored.map((f) => f.id).sort()).toEqual([
      'quote-tap-and-shelves-time-block',
      'quote-tap-swap-out-of-area',
      'quote-verified-portfolio-initial',
    ]);
    // A recorded answer: the label, with the steps and the headline the agent now drafts.
    const recorded = draftsTheLabel((fixture) => ({
      lines: fixture.expected_quote.lines.map((line) => ({
        line_key: null,
        description: line.description,
        hours: line.hours,
        materials: line.materials.map(itemOf),
        confidence: 0.8,
        category: line.category ?? null,
        not_included: ['Moving furniture'],
        assumptions: ['Clear access on the day'],
        scope_steps: ['Set up and protect the area', `${line.description}`, 'Test and clean up'],
      })),
      headline: 'Sorted in one visit',
      job_top_line: fixture.expected_quote.lines.map((l) => l.description).join(' and '),
    }));
    for (const fixture of factored) {
      const { trial, lines } = await playQuote(recorded, fixture);
      expect(lines, fixture.id).toMatchObject({ pass: true });
      const output = trial.output as {
        total_pence: number;
        headline: string;
        lines: Array<{
          category: string;
          scope_steps: string[];
          assumptions: string[];
          not_included: string[];
        }>;
      };
      expect(output.total_pence, fixture.id).toBe(fixture.expected_quote.total_pence);
      expect(output.headline).toBe('Sorted in one visit');
      expect(output.lines.map((l) => l.category)).toEqual(
        fixture.expected_quote.lines.map((l) => l.category),
      );
      for (const line of output.lines) {
        expect(line.scope_steps).toHaveLength(3);
        expect(line).toMatchObject({
          assumptions: ['Clear access on the day'],
          not_included: ['Moving furniture'],
        });
      }
    }
    // The wrong category is a failed line, where the label states one.
    const misfiled = draftsTheLabel((fixture) => ({
      lines: fixture.expected_quote.lines.map((line) => ({
        line_key: null,
        description: line.description,
        hours: line.hours,
        materials: line.materials.map(itemOf),
        confidence: 0.8,
        category: 'general_fixing',
        not_included: [],
        assumptions: [],
      })),
    }));
    const { lines } = await playQuote(
      misfiled,
      factored.find((f) => f.id === 'quote-tap-and-shelves-time-block')!,
    );
    expect(lines.pass).toBe(false);
    expect(lines.reasons.join('; ')).toMatch(/category general_fixing is not plumbing_minor/);
  });

  it('a failed draft is an error on the trial, which fails every grader', async () => {
    const { trial, lines } = await playQuote(
      new FakeModelClient({ specialist: () => ({ error: 'overloaded' }) }),
      quoteFixtures[0]!,
    );
    expect(trial.error).toMatch(/drafted nothing: overloaded/);
    expect(lines.pass).toBe(false);
  });
});

/** The gate suite's binding (WP4): the gate function over the taxonomy in force, no model. */
describe('the gate suite binding', () => {
  const gateFixtures = loadFixtures('gate').fixtures;

  it("grades every gate fixture as Ben's label, and names what was missing on a fail", async () => {
    expect(gateFixtures.length).toBeGreaterThanOrEqual(20);
    for (const fixture of gateFixtures) {
      const trial = await gateAgent(fixture, { suite: 'gate', trial: 1, k: 1 });
      expect(gateLabel(fixture, trial), fixture.id).toMatchObject({ pass: true });
      const output = trial.output as { verdict: string; missing: string[]; taxonomy_version: number };
      expect(output.taxonomy_version).toBe(GATE_TAXONOMY.version);
      expect(output.missing.length > 0, fixture.id).toBe(output.verdict === 'fail');
      expect(trial.spentPence).toBe(0);
    }
  });

  it('reports only the reopened field on a gate the quoter reopened', async () => {
    const fixture = gateFixtures.find((f) => f.id === 'gate-tap-reopened-unanswered')!;
    const trial = await gateAgent(fixture, { suite: 'gate', trial: 1, k: 1 });
    expect(trial.output).toMatchObject({ verdict: 'fail', missing: ['isolation_valve'], next: 'ask' });
  });
});

it('keeps overlapping trials’ provider costs separate under the shared guard', async () => {
  let release!: () => void;
  const bothStarted = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = 0;
  const guard = { add: () => ({ stop: null }) } as unknown as SpendGuard;
  const agent = metered<number>(async (tokens, context) => {
    if (++started === 2) release();
    await bothStarted;
    noteModelCall({
      provider: 'anthropic',
      model: 'claude-sonnet-5',
      shape: 'structured',
      usage: { inputTokens: tokens, outputTokens: 200 },
    });
    await Promise.resolve();
    return emptyTrial(String(tokens), 'live', context.trial);
  }, guard);
  const context = { suite: 'scoping' as const, trial: 1, k: 3 };
  const [first, second] = await Promise.all([agent(1000, context), agent(2000, context)]);
  expect(first.spentPence).toBeCloseTo(0.312);
  expect(second.spentPence).toBeCloseTo(0.468);
});
