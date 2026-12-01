/**
 * The gate's category taxonomy (WORK-PACKAGES.md WP4; PRD.md section 6, requirement 12): the job
 * categories the gate knows, the fields each one requires before the quote agent drafts, the
 * evidence that settles each field (a photo, a measurement or an answer) and the confidence each
 * must reach. It is data, a versioned file (`gate-taxonomy.json`) reviewed like code
 * (docs/handover/README.md, rule 7); a change bumps its `version` and runs the gate suite.
 *
 * The first ten categories are an open question to be written with Ben (PRD.md section 11). Until he
 * confirms them the file says `status: draft`, and every category, field and threshold in it is the
 * WP4 starting assumption.
 *
 * `odd_jobs` (version 3) is the eleventh: several small jobs a customer lists for one visit, or one
 * everyday job no other category names (a toilet seat, a picture to hang), so neither is left
 * without a category and handed to Ben to ask whether we do it. Since version 4 each job on its list
 * is scoped against its own kind of work (matching precedence: packages/domain/README.md,
 * "The scoping gate"). The matched category puts its `list_fields` on the gate
 * (three doors, two curtain poles and a room to paint need what
 * a door, a pole and a room each need). Since version 5 a job no category matches needs the list's
 * `other_job_fields` (its details), so a list is never complete on its jobs and materials alone
 * (the captain, 23 Oct 2026: "For mixed odd jobs wes till need details if possible").
 *
 * Since version 12 carpentry and joinery is a kind of its own (floorboards, skirting, panelling),
 * so a floorboard refit is not scoped as odd jobs. Its lines price as carpentry or flooring.
 * Boxing in pipework is not part of it: it stays everyday work, scoped by one question (the signed
 * journey old-stop-new-enquiry).
 *
 * The file is snake_case like the fixtures; the parsed value is the shape the gate in
 * @handy-os/domain reads (`GateRules`). `GateBrief` is the brief as the gate reads it, the shape a
 * gate fixture's `brief` holds.
 */
import { z } from 'zod';
import source from './gate-taxonomy.json' with { type: 'json' };
import { JOB_CATEGORIES, OPEN_QUESTION_IMPACTS } from './vocabulary';

export const GATE_EVIDENCE_TYPES = ['photo', 'measurement', 'answer'] as const;
export type GateEvidenceType = (typeof GATE_EVIDENCE_TYPES)[number];

const slug = z.string().regex(/^[a-z][a-z0-9_]*$/, 'a lower-case snake_case slug');
const confidence = z.number().min(0).max(1);

/**
 * The values every listed field takes besides its own: other (an answer outside the list, its words
 * kept in notes) and not_known (the customer cannot say). The handyman confirms either on arrival, so
 * neither holds the quote (the sweep, 26 Oct 2026: a bib tap and "mostly plasterboard" held it).
 */
export const GATE_OPEN_VALUES = ['other', 'not_known'] as const;

const pattern = z.string().refine(
  (source) => {
    try {
      new RegExp(source, 'i');
      return true;
    } catch {
      return false;
    }
  },
  { message: 'a regular expression' },
);

/**
 * A field is required unless it is `optional`: the hidden detail a job's price turns on (ruling 268:
 * an isolation valve, the wall, the paint there now, wired or battery, a fire door). Since version 7
 * it is data here rather than a paragraph of the lead's prompt, so code knows whether it was asked:
 * asked once, recorded when answered, and never holding the quote. `ask_match` is the words, as a
 * case-blind pattern, that show a question or a message is about it; `when_job` limits it to the jobs
 * whose words fit (a doorbell's wiring, not a toilet seat's).
 *
 * Since version 8 a hidden detail may be `assume`d instead of asked: a curtain pole, track or blind
 * goes up at a window, on an outside wall that is nearly always solid brick or block (the captain,
 * 5 Nov 2026: "curtains pole windows are mainly solid brick as they are on exterior walls so the
 * question wasnt needed"). The quote states the assumption, and the wall is asked about only when
 * the customer's words fit `ask_when_said` (plasterboard, a partition, a stud wall).
 *
 * Since version 10 a small job's water valve is asked only of work on the water: a bath panel, a bath
 * side or a shower screen is carpentry or fitting, not plumbing (the founder, 26 Nov 2026: a bath
 * panel job was asked whether the bath's water supply had a working isolation valve).
 *
 * Version 11 asks about a wall in words a customer can judge (solid or plasterboard; `value_aliases`
 * reads brick or block as solid), and a `new_build` wall is assumed plasterboard rather than asked
 * once the case says the home is one (the founder's quote review of 28 Nov 2026).
 */
const GateField = z
  .strictObject({
    key: slug,
    label: z.string().trim().min(1).max(120),
    evidence: z.enum(GATE_EVIDENCE_TYPES),
    min_confidence: confidence,
    values: z.array(z.string().min(1)).min(1).optional(),
    optional: z.literal(true).optional(),
    ask_match: pattern.optional(),
    when_job: pattern.optional(),
    /**
     * Since version 8: what the quote says it assumes while the field is not on the brief ("Assumes
     * solid brick or block wall"). An assumed detail is not asked about, by the lead or by the
     * quoter's questions, unless the customer's own words fit `ask_when_said`.
     */
    assume: z.string().trim().min(1).max(120).optional(),
    /** The customer's words, as a case-blind pattern, that put an assumed detail in doubt, so it is asked once. */
    ask_when_said: pattern.optional(),
    /** Other words for one of `values`, each mapped to the value it is recorded as. */
    value_aliases: z.record(z.string(), z.string()).optional(),
    /**
     * What a new build settles: while the field is not on the brief it is assumed to be `value`, the
     * quote says `assume`, and a question fitting `ask_match` is not asked.
     */
    new_build: z
      .strictObject({ value: z.string(), assume: z.string().trim().min(1).max(120), ask_match: pattern })
      .optional(),
  })
  .refine((f) => Object.values(f.value_aliases ?? {}).every((v) => f.values?.includes(v)), {
    message: 'an alias names one of the field’s values',
  })
  .refine((f) => !f.new_build || !!f.values?.includes(f.new_build.value), {
    message: 'a new build assumes one of the field’s values',
  })
  .refine((f) => !f.optional === !f.ask_match, { message: 'optional and ask_match go together' })
  .refine((f) => !f.when_job || f.optional, { message: 'when_job is only for an optional field' })
  .refine((f) => !f.assume || f.optional, { message: 'assume is only for an optional field' })
  .refine((f) => !f.assume === !f.ask_when_said, { message: 'assume and ask_when_said go together' })
  .transform((f) => ({
    key: f.key,
    label: f.label,
    evidence: f.evidence,
    minConfidence: f.min_confidence,
    values: f.values && [...f.values, ...GATE_OPEN_VALUES.filter((v) => !f.values!.includes(v))],
    ...(f.optional ? { optional: true as const, askMatch: f.ask_match! } : {}),
    ...(f.when_job ? { whenJob: f.when_job } : {}),
    ...(f.assume ? { assume: f.assume, askWhenSaid: f.ask_when_said! } : {}),
    ...(f.value_aliases ? { valueAliases: f.value_aliases } : {}),
    ...(f.new_build
      ? {
          newBuild: {
            value: f.new_build.value,
            assume: f.new_build.assume,
            askMatch: f.new_build.ask_match,
          },
        }
      : {}),
  }));

const GateCategory = z
  .strictObject({
    id: slug,
    label: z.string().trim().min(1).max(120),
    /** The pricing category the quote's lines are drafted under. */
    job_category: z.enum(JOB_CATEGORIES),
    /** The words, as a case-blind pattern, that make one job on a list this category's kind of work. */
    job_match: pattern.optional(),
    /** The fields a job of this kind still needs when it is one of several on a list; empty when it needs none. */
    list_fields: z.array(slug).optional(),
    /** A list category: each job on its list is scoped against its own kind's `list_fields`. */
    scope_each_job: z.boolean().optional(),
    /** On a list category, the fields needed only while a listed job matches no kind of work. */
    other_job_fields: z.array(slug).min(1).optional(),
    fields: z.array(GateField).min(1).max(20),
  })
  .refine((c) => new Set(c.fields.map((f) => f.key)).size === c.fields.length, {
    message: 'a field is named twice in the category',
  })
  .refine((c) => c.fields.some((f) => f.key === 'job_type'), {
    message: 'every category requires job_type',
  })
  .refine((c) => !c.job_match === !c.list_fields, {
    message: 'job_match and list_fields go together',
  })
  .refine(
    (c) =>
      (c.list_fields ?? []).every(
        (key) => key !== 'job_type' && c.fields.some((f) => f.key === key && !f.optional),
      ),
    { message: 'a list field is one of the category’s own required fields, never job_type' },
  )
  .refine((c) => !c.fields.some((f) => f.key === 'job_type' && f.optional), {
    message: 'job_type is never optional',
  })
  .refine(
    (c) =>
      !c.other_job_fields ||
      (c.scope_each_job &&
        c.other_job_fields.every((key) => key !== 'job_type' && c.fields.some((f) => f.key === key))),
    { message: 'other_job_fields are a list category’s own fields, never job_type' },
  )
  .transform((c) => ({
    id: c.id,
    label: c.label,
    jobCategory: c.job_category,
    ...(c.job_match ? { jobMatch: c.job_match, listFields: c.list_fields! } : {}),
    ...(c.scope_each_job ? { scopeEachJob: true } : {}),
    ...(c.other_job_fields ? { otherJobFields: c.other_job_fields } : {}),
    fields: c.fields,
  }));

export const GateTaxonomy = z
  .strictObject({
    /** Bumped on every change, so a gate decision names the rules it was made under. */
    version: z.number().int().min(1),
    /** `draft` until Ben confirms the categories (PRD.md section 11). */
    status: z.enum(['draft', 'confirmed']),
    note: z.string().trim().min(1).max(600),
    /** Questions the lead agent may ask before it offers a call or a site visit (PRD.md requirement 12). */
    question_budget: z.number().int().min(1).max(20),
    /** The open-question impacts that reopen the gate. */
    reopen_impacts: z.array(z.enum(OPEN_QUESTION_IMPACTS)).min(1),
    /** The threshold for a reopened field the category does not name. */
    reopen_min_confidence: confidence,
    /** The most the total may move between the draft and the sent quote for the edit to be minor (gate precision). */
    minor_edit_max_total_change: z.number().min(0).max(1),
    /** The words that say a home is a new build, and the words that say it is not. */
    new_build: z.strictObject({ said: pattern, denied: pattern }),
    /**
     * Details only a trade can judge (a board's profile or thickness, what lies under a floor): a
     * question fitting `ask_match` is never put to the customer, and the quote says `assume`.
     */
    trade_details: z
      .array(z.strictObject({ ask_match: pattern, assume: z.string().trim().min(1).max(120) }))
      .min(1),
    categories: z.array(GateCategory).min(1).max(50),
  })
  .refine((t) => new Set(t.categories.map((c) => c.id)).size === t.categories.length, {
    message: 'a category is named twice',
  })
  .transform((t) => ({
    version: t.version,
    status: t.status,
    note: t.note,
    questionBudget: t.question_budget,
    reopenImpacts: t.reopen_impacts,
    reopenMinConfidence: t.reopen_min_confidence,
    minorEditMaxTotalChange: t.minor_edit_max_total_change,
    newBuild: t.new_build,
    tradeDetails: t.trade_details.map((d) => ({ askMatch: d.ask_match, assume: d.assume })),
    categories: t.categories,
  }));
export type GateTaxonomy = z.output<typeof GateTaxonomy>;

/** The taxonomy in force: the file, parsed. A file that does not fit fails at import. */
export const GATE_TAXONOMY: GateTaxonomy = GateTaxonomy.parse(source);

/** The category ids the taxonomy knows. */
export const gateCategoryIds = (taxonomy: GateTaxonomy = GATE_TAXONOMY): string[] =>
  taxonomy.categories.map((c) => c.id);

const BriefField = z
  .strictObject({
    value: z.unknown(),
    confidence,
    /** The brief revision the field was recorded at; a reopened field is met only by a later one. */
    revision: z.number().int().min(0).optional(),
    /** Its evidence is words alone, no photo or video: a photo field then needs an explicit answer. */
    words_only: z.boolean().optional(),
    /** The customer gave it in words when we asked, with the photo ask no longer open: a photo field stands as described. */
    answered: z.boolean().optional(),
  })
  .transform((f) => ({
    value: f.value,
    confidence: f.confidence,
    revision: f.revision ?? null,
    ...(f.words_only === undefined ? {} : { wordsOnly: f.words_only }),
    ...(f.answered === undefined ? {} : { answered: f.answered }),
  }));

const BriefReopen = z
  .strictObject({
    fields: z.array(GateField).min(1),
    at_revision: z.number().int().min(0),
  })
  .transform((r) => ({
    fields: r.fields,
    atRevision: r.at_revision,
  }));

/** The brief as the gate reads it (`GateBriefInput` in @handy-os/domain). */
export const GateBrief = z
  .strictObject({
    category: slug.nullable(),
    fields: z.record(slug, BriefField),
    questions_asked: z.number().int().min(0),
    ben_marked_scoped: z.boolean().optional(),
    reopened: BriefReopen.optional(),
  })
  .transform((b) => ({
    category: b.category,
    fields: b.fields,
    questionsAsked: b.questions_asked,
    benMarkedScoped: b.ben_marked_scoped ?? false,
    reopened: b.reopened ?? null,
  }));
export type GateBrief = z.output<typeof GateBrief>;
