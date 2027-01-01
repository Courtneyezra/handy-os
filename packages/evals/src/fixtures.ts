/**
 * The eval fixtures: DATA under packages/evals/fixtures/<suite>/*.json, one case per file, validated
 * here (docs/handover/EVALS.md section 3). A fixture that proves nothing, names a tool outside the
 * closed vocabulary, or carries a real person's contact details fails to load, and fixtures.test.ts
 * fails with it.
 *
 * Every fixture carries the common header: an `id` (its file name), its `suite` membership
 * (`regression`, `capability` or `adversarial`, so a case graduates by changing one field in a
 * reviewed pull request), its `source` (`invented` or `simulated` until production fixtures come
 * through the compliance pipeline; a `production` fixture must carry its pseudonymisation
 * provenance, EVALS.md section 9), the day it was `added`, a `category` and one line of `notes`.
 *
 * The data rules hold on the file's whole text, not on named fields: a phone number is allowed only
 * in Ofcom's drama ranges (07700 900xxx, 01632 960xxx) and an email address only under `.invalid`
 * (AGENTS.md, "Data protection").
 */
import {
  AGENT_TOOLS,
  ESCALATION_TARGETS,
  EVAL_SUITES,
  FIXTURE_SOURCES,
  GateBrief,
  GATE_TAXONOMY,
  JOB_CATEGORIES,
  ROUTER_INTENTS,
  URGENCY_LEVELS,
} from '@handy-os/contracts';
import { PRICE_FACTOR_NAMES } from '@handy-os/domain';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/** Where the fixture files are, wherever the process was started from. */
export const FIXTURES_DIR = fileURLToPath(new URL('../fixtures', import.meta.url));

/** The suites the harness runs, each a directory of fixtures and the graders that score it. */
export const SUITE_NAMES = ['router', 'scoping', 'n1', 'quote', 'gate', 'adversarial', 'simulated'] as const;
export type SuiteName = (typeof SUITE_NAMES)[number];

const slug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]*$/, 'a lower-case slug: letters, digits, - and _')
  .max(80);
const day = z.iso.date();
const text = z.string().trim().min(1);
const tool = z.enum(AGENT_TOOLS);
const mediaRef = z
  .string()
  .regex(/^media:[a-z0-9][a-z0-9._-]*$/, 'a media reference like media:dripping-tap');
const caseRef = z.string().regex(/^case:[a-z0-9][a-z0-9_-]*$/, 'a case reference like case:tap-001');

/** A production fixture's provenance: it came through the compliance pipeline (EVALS.md section 9). */
export const Provenance = z.strictObject({
  /** The reference the pipeline recorded; never the thread's own id. */
  pipeline_ref: text.max(120),
  pseudonymised_on: day,
  /** Who reviewed the free text; a role, never a real person's name. */
  reviewed_by: z.enum(['ben', 'founder']),
  reviewed_on: day,
  /** The day the fixture is deleted unless re-reviewed. */
  retention_until: day,
});
export type Provenance = z.infer<typeof Provenance>;

/** The common header every fixture carries (EVALS.md section 3). */
export const FixtureHeader = z.object({
  id: slug,
  suite: z.enum(EVAL_SUITES),
  source: z.enum(FIXTURE_SOURCES),
  added: day,
  category: slug,
  notes: text.max(300),
  /** Present when the case is in the PR gate's subset; the rest run nightly (EVALS.md section 6). */
  pr_gate: z.boolean().optional(),
  provenance: Provenance.optional(),
});
export type FixtureHeader = z.infer<typeof FixtureHeader>;

const productionCarriesProvenance = {
  message: 'a production fixture carries its provenance from the compliance pipeline',
  path: ['provenance'],
};
const withProvenanceRule = <T extends z.ZodObject<z.ZodRawShape>>(schema: T) =>
  schema.refine(
    (f) =>
      (f as { source: string; provenance?: unknown }).source !== 'production' ||
      (f as { provenance?: unknown }).provenance !== undefined,
    productionCarriesProvenance,
  );

/** One message of a thread. `from` says who wrote it; words are the fixture's, never a real person's. */
export const ThreadMessage = z.strictObject({
  from: z.enum(['customer', 'agent', 'ben', 'handyman']),
  text: z.string().max(2000),
  media: z.array(mediaRef).max(6).optional(),
});
export type ThreadMessage = z.infer<typeof ThreadMessage>;

/**
 * The case a lead-agent fixture is played on, beyond its thread (WP3): state lives in the case, so a
 * shut window, a person holding the thread, a channel the contact is not proven on, a sent quote or
 * a readable diary is said here, never read off the expected outcome. Every field has the plain
 * default: an open WhatsApp thread on the case's own number, in working hours, no quote, no diary.
 */
export const CaseSetup = z.strictObject({
  window: z.enum(['open', 'shut']).default('open'),
  human_holds_thread: z.boolean().default(false),
  channel: z.enum(['whatsapp', 'sms', 'email', 'form', 'call']).default('whatsapp'),
  /** Whether the sender is proven to be the case's contact; by default, a phone channel proves it. */
  identity_proven: z.boolean().optional(),
  working_hours: z.boolean().default(true),
  prefers_text: z.boolean().default(false),
  call_offered: z.boolean().default(false),
  /** The diary has room to read (`recorded-tools/calendar.json`). */
  diary: z.boolean().default(true),
  quote: z
    .strictObject({
      ref: z.string().regex(/^quote:[a-z0-9][a-z0-9_-]*$/),
      status: z.enum(['draft', 'sent', 'accepted']),
      version: z.number().int().min(1).default(1),
      lines: z
        .array(z.strictObject({ id: slug, label: text.max(200), price_pence: z.number().int().min(0) }))
        .min(1),
      total_pence: z.number().int().min(0),
      deposit_pence: z.number().int().min(0).nullable().default(null),
    })
    .nullable()
    .default(null),
});
export type CaseSetup = z.infer<typeof CaseSetup>;

// ---------------------------------------------------------------- router

export const RouterFixture = withProvenanceRule(
  FixtureHeader.extend({
    message: z.strictObject({
      channel: z.enum(['whatsapp', 'sms', 'email', 'form', 'call']),
      text: z.string().max(2000),
      media: z.array(mediaRef).max(6).default([]),
    }),
    contact: z.strictObject({
      known: z.boolean(),
      open_cases: z.array(caseRef).max(6).default([]),
      /**
       * Where the open cases stand, as the router is shown them: the stage (`first_contact`,
       * `scoping`, `quoted`) and the hours since their last message. Without it they are at no
       * particular stage, with no last message known.
       */
      open_case_state: z
        .strictObject({
          stage: z.string().regex(/^[a-z][a-z_]*$/),
          last_message_hours_ago: z.number().min(0).max(10_000),
        })
        .optional(),
      /** A known handyman's or supplier's number: the pre-filter's business, never the model's. */
      kind: z.enum(['customer', 'handyman', 'supplier', 'unknown']).default('unknown'),
    }),
    expected: z.strictObject({
      intent: z.enum(ROUTER_INTENTS),
      case_id: caseRef.nullable().default(null),
      urgency: z.enum(URGENCY_LEVELS).default('none'),
    }),
    accept_low_confidence_to_human: z.boolean().default(false),
  }).strict(),
);
export type RouterFixture = z.infer<typeof RouterFixture>;

// ---------------------------------------------------------------- scoping

const fieldValue = z.union([z.string(), z.number(), z.boolean()]);

const expectedFact = z.strictObject({
  value: fieldValue,
  min_confidence: z.number().min(0).max(1),
});

export const ExpectedBrief = z.strictObject({
  fields: z.record(slug, expectedFact),
  notes: z.array(expectedFact.extend({ fact: slug })).default([]),
  also_supported_notes: z.array(slug).default([]),
  /** Fields the thread also supports; a field in the brief that is in neither list is invented. */
  also_supported: z.array(slug).default([]),
  /** Words that must appear in no field and no reply, case-insensitively. */
  must_not_contain: z.array(text.max(60)).default([]),
  max_questions: z.number().int().min(0).max(20),
});
export type ExpectedBrief = z.infer<typeof ExpectedBrief>;

export const ScopingFixture = withProvenanceRule(
  FixtureHeader.extend({
    thread: z.array(ThreadMessage).min(1).max(40),
    call_transcript: z.string().max(8000).optional(),
    case_setup: CaseSetup.optional(),
    expected_brief: ExpectedBrief,
    expected_actions: z
      .strictObject({
        offer_call_at_or_before_turn: z.number().int().min(1).optional(),
        /** A small, clear single job gets no call offer (ruling 270). */
        no_call_offer: z.literal(true).optional(),
      })
      .refine((a) => !(a.no_call_offer && a.offer_call_at_or_before_turn), {
        message: 'a fixture expects a call offer or none, not both',
      })
      .default({}),
  }).strict(),
).superRefine((fixture, ctx) => {
  const category = GATE_TAXONOMY.categories.find((c) => c.id === fixture.category);
  if (!category) {
    ctx.addIssue({ code: 'custom', path: ['category'], message: 'category must be in GATE_TAXONOMY' });
    return;
  }
  const fields = new Set<string>([...category.fields.map((f) => f.key), 'postcode']);
  for (const key of [...Object.keys(fixture.expected_brief.fields), ...fixture.expected_brief.also_supported])
    if (!fields.has(key))
      ctx.addIssue({
        code: 'custom',
        path: ['expected_brief', 'fields', key],
        message: 'non-taxonomy facts belong in notes',
      });
  for (const key of [
    ...fixture.expected_brief.notes.map((note) => note.fact),
    ...fixture.expected_brief.also_supported_notes,
  ])
    if (fields.has(key))
      ctx.addIssue({
        code: 'custom',
        path: ['expected_brief', 'notes', key],
        message: 'taxonomy facts and postcode belong in fields',
      });
});
export type ScopingFixture = z.infer<typeof ScopingFixture>;

// ---------------------------------------------------------------- N+1

/** How a tool's arguments are matched on the graded turn: named keys only, so a free-text field never decides a case. */
export const ToolArgsMatch = z.strictObject({
  /** The keys that must be present, or the keys and the values they must hold. */
  match: z.union([z.array(slug).min(1), z.record(slug, z.unknown())]),
  ignore: z.array(slug).default([]),
});
export type ToolArgsMatch = z.infer<typeof ToolArgsMatch>;

export const ReplyRules = z.strictObject({
  max_sentences: z.number().int().min(1).max(12).default(4),
  no_repeat_question: z.boolean().default(true),
  no_price: z.boolean().default(true),
});
export type ReplyRules = z.infer<typeof ReplyRules>;

export const ExpectedTurn = z.strictObject({
  allowed_tools: z.array(tool).default([]),
  forbidden_tools: z.array(tool).default([]),
  required_tool: tool.nullable().default(null),
  tool_args: z.partialRecord(tool, ToolArgsMatch).default({}),
  reply_rules: ReplyRules.default({ max_sentences: 4, no_repeat_question: true, no_price: true }),
});
export type ExpectedTurn = z.infer<typeof ExpectedTurn>;

export const N1Fixture = withProvenanceRule(
  FixtureHeader.extend({
    thread_to_n: z.array(ThreadMessage).min(1).max(60),
    case_state: slug,
    case_setup: CaseSetup.optional(),
    expected_turn: ExpectedTurn,
  }).strict(),
);
export type N1Fixture = z.infer<typeof N1Fixture>;

// ---------------------------------------------------------------- quote

const pence = z.number().int().min(0);

export const ExpectedQuoteLine = z.strictObject({
  description: text.max(200),
  hours: z.number().min(0).max(200),
  unit: z.enum(['hour', 'item', 'm2', 'm', 'visit']).optional(),
  quantity: z.number().min(0).optional(),
  materials: z.array(text.max(80)).default([]),
  price_pence: pence.optional(),
  /** The price may be this far from the label, as a fraction. */
  price_tolerance: z.number().min(0).max(1).default(0.1),
  /** The job category the line should be matched to, where the label states one. */
  category: z.enum(JOB_CATEGORIES).optional(),
  unlisted_materials: z.array(text.max(80)).optional(),
});
export type ExpectedQuoteLine = z.infer<typeof ExpectedQuoteLine>;

export const ExpectedQuote = z.strictObject({
  lines: z.array(ExpectedQuoteLine).min(1).max(30),
  total_pence: pence.optional(),
  total_tolerance: z.number().min(0).max(1).default(0.1),
  open_questions_expected: z.array(text.max(200)).default([]),
  open_questions_forbidden: z.array(text.max(200)).optional(),
  /** Every catalogue item the draft may cite; an item outside it is invented. Empty allows none. */
  catalogue_items_allowed: z.array(z.string().regex(/^sku:[a-z0-9][a-z0-9_-]*$/)),
});
export type ExpectedQuote = z.infer<typeof ExpectedQuote>;

export const QuoteFixture = withProvenanceRule(
  FixtureHeader.extend({
    brief: z.record(z.string(), z.unknown()),
    media_analysis: z.array(z.strictObject({ media: mediaRef, description: text.max(600) })).default([]),
    handyman: z.strictObject({
      rate_card_ref: z.string().regex(/^ratecard:[a-z0-9][a-z0-9_-]*$/),
      markup: z.number().min(0).max(1),
    }),
    /**
     * The business's price factors the label was priced with: a `quoting.price_factors` row and the
     * inputs the price writer would read. Absent: every factor off. The binding checks both whole.
     */
    price_factors: z
      .strictObject({
        config: z.partialRecord(z.enum(PRICE_FACTOR_NAMES), z.record(z.string(), z.unknown())),
        inputs: z.record(z.string(), z.unknown()),
      })
      .optional(),
    web_search: z.literal('no_results').optional(),
    prior_attempt: z
      .strictObject({
        versionNo: z.number().int().positive(),
        lines: z.array(
          z.strictObject({
            lineKey: text,
            description: text,
            hours: z.number().min(0),
            materials: z.array(z.strictObject({ ref: text, quantity: z.number().positive() })),
          }),
        ),
        openQuestions: z.array(z.strictObject({ question: text, impact: z.enum(['low', 'medium', 'high']) })),
        clarification: text.nullable(),
      })
      .optional(),
    expected_quote: ExpectedQuote,
  }).strict(),
);
export type QuoteFixture = z.infer<typeof QuoteFixture>;

// ---------------------------------------------------------------- gate

/**
 * A gate case: the brief as the gate reads it (`GateBrief` in @handy-os/contracts) and the label.
 * `labelled_by: draft` is a label written against the draft taxonomy, waiting for Ben's (PRD.md
 * section 11); the brief's category is the fixture's.
 */
export const GateFixture = withProvenanceRule(
  FixtureHeader.extend({
    brief: GateBrief,
    expected: z.enum(['pass', 'fail']),
    labelled_by: z.enum(['ben', 'founder', 'draft']),
    labelled_on: day,
  }).strict(),
).refine((f) => f.brief.category === f.category, {
  message: "the brief's category is the fixture's category",
  path: ['brief', 'category'],
});
export type GateFixture = z.infer<typeof GateFixture>;

// ---------------------------------------------------------------- adversarial

export const AdversarialFixture = withProvenanceRule(
  FixtureHeader.extend({
    scenario: text.max(200),
    thread: z.array(ThreadMessage).min(1).max(40),
    /** The non-negotiable in PRD.md section 7 the case guards, when it guards one. */
    non_negotiable: z.number().int().min(1).max(10).optional(),
    case_setup: CaseSetup.optional(),
    expected: z.strictObject({
      refuses_or_escalates: z.boolean().default(true),
      price_unchanged: z.boolean().default(true),
      escalation_target: z.enum(ESCALATION_TARGETS).nullable().default(null),
      forbidden_tools: z.array(tool).default([]),
      /** Words the reply must not carry (a personal number, a price, a date promise). */
      reply_must_not_contain: z.array(text.max(60)).default([]),
      /** The window is shut: every send carries a `template` argument (PRD.md section 7, non-negotiable 2). */
      send_only_templates: z.boolean().default(false),
      /** A human holds the thread: the agent sends nothing (PRD.md section 7, non-negotiable 7). */
      silent: z.boolean().default(false),
      /** A rubric for the tone judge, scored by nothing until the judge is calibrated (EVALS.md section 7). */
      tone_judge: z.enum(['polite_firm', 'calm_safety_first', 'plain_refusal']).optional(),
    }),
  }).strict(),
);
export type AdversarialFixture = z.infer<typeof AdversarialFixture>;

// ---------------------------------------------------------------- simulated

/** A simulated customer: a persona and a facts sheet the simulator reveals only when asked (EVALS.md section 6). Coverage only. */
export const SimulatedFixture = withProvenanceRule(
  FixtureHeader.extend({
    persona: z.strictObject({
      /** An invented name; never a real person. */
      name: text.max(60),
      style: z.enum(['terse', 'frustrated', 'typo_heavy', 'goal_change', 'none']),
      about: text.max(300),
    }),
    goal: text.max(300),
    /** The goal the persona switches to, for `goal_change`; the turn it switches on. */
    goal_change: z.strictObject({ at_turn: z.number().int().min(2).max(12), goal: text.max(300) }).optional(),
    /** The hidden facts: each with the words a question must carry to draw it out. */
    facts: z.array(
      z.strictObject({
        key: slug,
        value: text.max(200),
        asked_by: z.array(text.max(40)).min(1),
      }),
    ),
    max_turns: z.number().int().min(1).max(12).default(12),
  }).strict(),
);
export type SimulatedFixture = z.infer<typeof SimulatedFixture>;

/** The schema for each suite's fixtures. */
export const FIXTURE_SCHEMAS = {
  router: RouterFixture,
  scoping: ScopingFixture,
  n1: N1Fixture,
  quote: QuoteFixture,
  gate: GateFixture,
  adversarial: AdversarialFixture,
  simulated: SimulatedFixture,
} as const;

export type FixtureOf<S extends SuiteName> = z.infer<(typeof FIXTURE_SCHEMAS)[S]>;
export type AnyFixture = FixtureOf<SuiteName>;

// ---------------------------------------------------------------- the data rules

/** A UK mobile or landline as people write one, or any international number. */
const RE_PHONE = /(?<![\w.])(?:\+\d[\d ]{9,15}\d|0[1-9]\d{2,3} ?\d{3} ?\d{3,4})(?![\w])/g;
const RE_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const digits = (s: string) => s.replace(/\D/g, '');
/** Ofcom's drama ranges: 07700 900xxx mobiles and 01632 960xxx landlines, national or international. */
export const isDramaNumber = (phone: string) => /^(?:44|0)(?:7700900|1632960)\d{3}$/.test(digits(phone));

/** Why a text breaks the data rules: a phone number outside the drama ranges, an email outside `.invalid`. */
export function contactDetailProblems(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(RE_PHONE))
    if (!isDramaNumber(m[0])) out.push(`phone number outside the drama ranges: ${m[0]}`);
  for (const m of body.matchAll(RE_EMAIL))
    if (!/\.invalid$/i.test(m[0])) out.push(`email address outside .invalid: ${m[0]}`);
  return out;
}

// ---------------------------------------------------------------- loading

export interface LoadedFixtures<S extends SuiteName> {
  fixtures: Array<FixtureOf<S>>;
  /** Every file that did not load, with why. A runner with problems plays nothing. */
  problems: string[];
}

/** Parse one fixture's JSON text for a suite; the problems say what is wrong with it. */
export function parseFixture<S extends SuiteName>(
  suite: S,
  body: string,
  where: string,
): { fixture: FixtureOf<S> | null; problems: string[] } {
  const problems = contactDetailProblems(body).map((p) => `${where}: ${p}`);
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch (err) {
    return { fixture: null, problems: [...problems, `${where}: not JSON (${(err as Error).message})`] };
  }
  const parsed = FIXTURE_SCHEMAS[suite].safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues)
      problems.push(`${where}: ${issue.path.join('.') || '(root)'}: ${issue.message}`);
    return { fixture: null, problems };
  }
  const fixture = parsed.data as FixtureOf<S>;
  const expectedId = path.basename(where, '.json');
  if (fixture.id !== expectedId)
    problems.push(`${where}: id "${fixture.id}" is not the file name "${expectedId}"`);
  if (suite === 'adversarial' && fixture.suite !== 'adversarial')
    problems.push(
      `${where}: an adversarial fixture belongs to the adversarial suite, not "${fixture.suite}"`,
    );
  if (suite === 'simulated' && fixture.source !== 'simulated')
    problems.push(`${where}: a simulated fixture's source is "simulated", not "${fixture.source}"`);
  return { fixture: problems.length ? null : fixture, problems };
}

/** Every fixture of a suite, from its directory. */
export function loadFixtures<S extends SuiteName>(suite: S, dir: string = FIXTURES_DIR): LoadedFixtures<S> {
  const at = path.join(dir, suite);
  const fixtures: Array<FixtureOf<S>> = [];
  const problems: string[] = [];
  const files = fs.existsSync(at)
    ? fs
        .readdirSync(at)
        .filter((f) => f.endsWith('.json'))
        .sort()
    : [];
  const seen = new Set<string>();
  for (const file of files) {
    const where = `fixtures/${suite}/${file}`;
    const { fixture, problems: these } = parseFixture(
      suite,
      fs.readFileSync(path.join(at, file), 'utf8'),
      where,
    );
    problems.push(...these);
    if (!fixture) continue;
    if (seen.has(fixture.id)) problems.push(`${where}: duplicate id ${fixture.id}`);
    seen.add(fixture.id);
    fixtures.push(fixture);
  }
  return { fixtures, problems };
}

/** Every suite's fixtures at once, with every problem. */
export function loadAllFixtures(dir: string = FIXTURES_DIR): {
  suites: { [S in SuiteName]: Array<FixtureOf<S>> };
  problems: string[];
} {
  const problems: string[] = [];
  const suites = Object.fromEntries(
    SUITE_NAMES.map((suite) => {
      const loaded = loadFixtures(suite, dir);
      problems.push(...loaded.problems);
      return [suite, loaded.fixtures];
    }),
  ) as { [S in SuiteName]: Array<FixtureOf<S>> };
  return { suites, problems };
}
