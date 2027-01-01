/**
 * The screen-view contract of Revision 15 (HAO-1755, part screen-contract): the one shape every new
 * screen reads, so a screen can be built before a design is ranked and bound to its owner later.
 *
 * Three things live here, none of which reads data:
 *  - the subject facts: the names of the 57 public view fields that fixture version 4 checks through
 *    read_operator, reopen_service_view, read_due, read_milestone, read_scoped_work,
 *    read_current_picker, typed_preview and request_drafts, with the value types v4 reports, plus the
 *    facts those fixtures do not cover, named as today's owners name them;
 *  - the obligation a view carries (the band kit's fields, with the holder, acknowledgement and state);
 *  - HAO-1654 part 2's closed block catalogue and the ViewSpec a surface is drawn from. A ViewSpec is a
 *    layout proposal: it holds structure and static copy and names the facts and subjects a block
 *    reads, never an owner value. The values arrive in the ScreenView.
 *
 * Who is looking and what they may read come from the trusted projection (`TrustedProjection`),
 * never from the spec or the view being checked; both checks compare against it.
 */
import { z } from 'zod';
import { ROLES, type Role } from './roles';

export const SCREEN_SURFACES = ['desk', 'handyman', 'homes', 'founder'] as const;
export type ScreenSurface = (typeof SCREEN_SURFACES)[number];

const text = z.string().min(1);
const id = z.string().min(1);
const iso = z.iso.datetime({ offset: true });
const pence = z.number().int().min(0);
const seconds = z.number();
const count = z.number().int().min(0);
/** An identifier an owner assigns, which v4 reports as a number or a string. */
const ownerKey = z.union([z.number().int(), text]);

/** A button a screen offers: never a price, only a label and whether it is the quieter one. */
const screenAction = z.strictObject({ id, label: text, quiet: z.boolean().optional() });

/** One line of a handyman's scope: what it covers and the time on site, never an amount. */
const scopeItem = z.strictObject({
  id,
  title: text,
  detail: text.optional(),
  time: text.optional(),
  status: z.enum(['agreed', 'proposed', 'waiting', 'approved', 'declined', 'pending-send']),
  changed: z.boolean(),
});

/** One line of the payer's page, the only place a line's amount is drawn. */
const payerLine = z.strictObject({
  id,
  title: text,
  detail: text.optional(),
  price_pence: pence,
  kind: z.enum(['agreed', 'new', 'removed']),
});

/**
 * Subject facts by family. Names in the v4 families (urgent, callback, quote, booking, duty, view,
 * visit, repair, finance, picker, messages, tv, legacy, tools, other) are the fixture's own: fixture
 * paths with a per-run key (`messages/<key>/purpose`, `v4-finance/<key>/owner`) drop the key and the
 * `v4-` prefix. Value types are the ones v4 reports: a field v4 reports as null accepts null, a
 * count v4 reports as a number is a number. `handycam`, `payer` and `founder` are not in the fixtures
 * and take the names of their owners: `quoteScopeRevisions` (revision, answers, evidence), the
 * landlord plan's `spendingLimitPence` and `emergencyLimitPence`, an objective's `budgetPence`, and
 * the settings key `policy.refund_limit_pence`. The founder's other money powers take the same
 * pattern: a cap or limit in pence (`quote_discount_cap_pence`, `goodwill_pence`,
 * `return_visit_limit_pence`), each present only while its power is on.
 */
export const SubjectFactFamilies = {
  urgent: z.strictObject({
    current_holder: id.nullable(),
    disposition: text.nullable(),
    elapsed_s: seconds,
    human_ack: text.nullable(),
    last_confirmed_progress_s: seconds.nullable(),
    next_due_s: seconds.nullable(),
    original_due_s: seconds,
    status: text,
    visible: z.boolean(),
  }),
  callback: z.strictObject({
    current_owner: id.nullable(),
    original_due_s: seconds,
    outcome: text.nullable(),
    status: text,
  }),
  quote: z.strictObject({
    approved_send_count: count,
    draft_failure: text.nullable(),
    last_decision: text.nullable(),
    missing_fields: z.array(text),
    model_calls_since_preview_requested: count,
    new_approved: ownerKey.nullable(),
    old_pence: pence,
    old_version: ownerKey,
    preview: z.union([text, z.number()]).nullable(),
    preview_pence: pence,
    /** The payer's lines of a changed scope, with an amount each. A price fact, so a handyman's view refuses it. */
    lines: z.array(payerLine),
    verified_evidence: z.array(text),
  }),
  booking: z.strictObject({
    charge_pence: pence,
    current_ends_at: iso,
    current_starts_at: iso,
    monday_is_preference_only: z.boolean(),
    terms_id: id,
    version: ownerKey,
  }),
  duty: z.strictObject({
    closing_evidence: text.nullable(),
    current_owner: id.nullable(),
    durable_count: count,
    human_ack: text.nullable(),
    original_due_s: seconds,
    visible: z.boolean(),
  }),
  view: z.strictObject({
    allowed: z.boolean(),
    evidence: z.array(text),
    subjects: z.array(id),
  }),
  visit: z.strictObject({
    id: id.nullable(),
    status: text,
    /** The arrival slot, such as "10:30 to 12:30". */
    slot: text,
    area: text,
    chips: z.array(z.strictObject({ text, tone: z.enum(['ok', 'warn', 'bad', 'none']) })),
    actions: z.array(screenAction),
  }),
  repair: z.strictObject({ status: text }),
  finance: z.strictObject({ owner: id.nullable(), status: text }),
  picker: z.strictObject({ decision: text.nullable(), visible_subject: id.nullable() }),
  messages: z.strictObject({ purpose: text, question_count: count }),
  tv: z.strictObject({
    attachment_count: count,
    original_update_due_s: seconds,
    photo: text.nullable(),
    reminder_state: text,
    status: text,
  }),
  legacy: z.strictObject({ open_visit_unassigned: count }),
  tools: z.strictObject({ global_mount: z.boolean(), unrelated_subject_access_count: count }),
  other: z.strictObject({ reminder_state: text }),
  handycam: z.strictObject({
    status: z.enum([
      'recording',
      'read',
      'waiting',
      'approved',
      'declined',
      'offline',
      'checked',
      // Live finds only: Handy is still reading it, or asks him first.
      'pricing',
      'asking',
    ]),
    /** What Handy asks him before it can price the find. */
    questions: z.array(text),
    scope_revision: count,
    answers: z.record(z.string(), z.union([z.string(), z.number()])),
    evidence: z.array(text),
    drafts_pending: count,
    scope_items: z.array(scopeItem),
    /** The voice note's length, such as "0:42". */
    recording_elapsed: text,
    /** Handy's read of the note: what it heard and the scope change it made of it. */
    heard: text,
    made: text,
    /** A draft held on the phone: when it was saved, the scope version it was checked against, and what moved. */
    draft_saved_at: text,
    draft_checked_against: count,
    draft_changed_since: text,
    note: text,
    actions: z.array(screenAction),
  }),
  payer: z.strictObject({
    spending_limit_pence: pence,
    emergency_limit_pence: pence,
    budget_pence: pence.nullable(),
    budget_spent_pence: pence,
    budget_reserved_pence: pence,
    /** The words of the payer's approval page: its heading, the greeting under it and who looks after the job. */
    heading: text,
    intro: text,
    contact: text,
  }),
  founder: z.strictObject({
    // The four money powers: a limit that is present means the power is on, absent means it is off.
    quote_discount_cap_pence: pence,
    goodwill_pence: pence,
    goodwill_month_pence: pence,
    refund_limit_pence: pence,
    return_visit_limit_pence: pence,
    goodwill_month_spent_pence: pence,
    goodwill_offers_month: count,
    shadow: z.boolean(),
    // The week: the share of paid jobs nobody touched, and the figures beside it.
    week_of: text,
    untouched_percent: z.number().int().min(0).max(100),
    untouched_period: text,
    touched_count: count,
    paid_jobs: count,
    taken_pence: pence,
    complaints: count,
    complaints_open: count,
    // On a paid-job subject: when it was paid. On a suggestion subject: what Handy suggested and what Ben decided (null until he does).
    paid_label: text,
    handy_suggested: text,
    ben_decision: text.nullable(),
  }),
} as const;

export type SubjectFactFamily = keyof typeof SubjectFactFamilies;

/** The fields of a family, as `family.field`. */
export function factNamesOf(family: SubjectFactFamily): string[] {
  return Object.keys(SubjectFactFamilies[family].shape).map((field) => `${family}.${field}`);
}

export const SCREEN_FACT_NAMES = (Object.keys(SubjectFactFamilies) as SubjectFactFamily[]).flatMap(
  factNamesOf,
) as [string, ...string[]];

/** The public view fields fixture version 4 checks through the eight read steps. */
export const V4_PUBLIC_VIEW_FIELD_COUNT = 57;

const SubjectFacts = z.strictObject({
  urgent: SubjectFactFamilies.urgent.partial().optional(),
  callback: SubjectFactFamilies.callback.partial().optional(),
  quote: SubjectFactFamilies.quote.partial().optional(),
  booking: SubjectFactFamilies.booking.partial().optional(),
  duty: SubjectFactFamilies.duty.partial().optional(),
  view: SubjectFactFamilies.view.partial().optional(),
  visit: SubjectFactFamilies.visit.partial().optional(),
  repair: SubjectFactFamilies.repair.partial().optional(),
  finance: SubjectFactFamilies.finance.partial().optional(),
  picker: SubjectFactFamilies.picker.partial().optional(),
  messages: SubjectFactFamilies.messages.partial().optional(),
  tv: SubjectFactFamilies.tv.partial().optional(),
  legacy: SubjectFactFamilies.legacy.partial().optional(),
  tools: SubjectFactFamilies.tools.partial().optional(),
  other: SubjectFactFamilies.other.partial().optional(),
  handycam: SubjectFactFamilies.handycam.partial().optional(),
  payer: SubjectFactFamilies.payer.partial().optional(),
  founder: SubjectFactFamilies.founder.partial().optional(),
});
export type SubjectFacts = z.infer<typeof SubjectFacts>;

export const SUBJECT_KINDS = [
  'chat',
  'urgent',
  'callback',
  'complaint',
  'quote',
  'booking',
  'job',
  'visit',
  'repair',
  'finance',
  'home',
  'scope',
  'founder_money',
] as const;

/** A subject names its business: a view never mixes businesses, and the checks read this field. */
export const SubjectRef = z.strictObject({ business: id, id });
export type SubjectRef = z.infer<typeof SubjectRef>;

export const ScreenSubject = SubjectRef.extend({
  kind: z.enum(SUBJECT_KINDS),
  label: text,
  facts: SubjectFacts,
});
export type ScreenSubject = z.infer<typeof ScreenSubject>;

export const OBLIGATION_STATES = [
  'open',
  'taken',
  'held',
  'waiting',
  'arrived',
  'approved',
  'declined',
  'offline',
  'paused',
  'closed',
] as const;

const Holder = z.strictObject({ kind: z.enum(['party', 'agent', 'system']), id });

/** The band kit's obligation fields (subjects, accountable role, due, next action, closing evidence), plus holder, acknowledgement and state. */
export const ScreenObligation = z.strictObject({
  subjects: z.array(SubjectRef).min(1),
  accountableRole: z.enum(ROLES),
  holder: Holder.nullable(),
  dueAt: iso.optional(),
  /** How the holder is named on screen, such as "You, on site"; the role alone does not say it. */
  accountableLabel: text.optional(),
  /** The due time in the owner's words, such as "Answer by 17:00, or Ben phones". */
  dueLabel: text.optional(),
  nextAction: z.strictObject({ id, label: text }).optional(),
  closingEvidence: text.optional(),
  acknowledgement: z.strictObject({
    state: z.enum(['none', 'pending', 'acknowledged']),
    by: Holder.optional(),
    at: iso.optional(),
  }),
  state: z.enum(OBLIGATION_STATES),
});
export type ScreenObligation = z.infer<typeof ScreenObligation>;

export const ScreenView = z.strictObject({
  surface: z.enum(SCREEN_SURFACES),
  role: z.enum(ROLES),
  business: id,
  subjects: z.array(ScreenSubject),
  obligations: z.array(ScreenObligation),
});
export type ScreenView = z.infer<typeof ScreenView>;

/* ---- the block catalogue ---- */

const factName = z.enum(SCREEN_FACT_NAMES);
/** A fact is always read from one named subject, so one job's value cannot appear on another's. */
export const FactBinding = z.strictObject({ subject: SubjectRef, fact: factName });
export type FactBinding = z.infer<typeof FactBinding>;
const bind = z.array(FactBinding).min(1);
const subjectRefs = z.array(SubjectRef).min(1);
const label = text;

/**
 * A block proposes where to draw and what to name, never a value: `bind` names the facts it reads, each from one subject, and
 * `subjects` the subjects whose obligations, evidence or messages it reads. Titles and column
 * labels are static copy.
 */
const block = <K extends string, S extends z.ZodRawShape>(kind: K, shape: S) =>
  z.strictObject({ block: z.literal(kind), eyebrow: text.optional(), ...shape });

export const BLOCK_SCHEMAS = {
  /** The approved headline band: a pill, a headline with an amber part, one line below. */
  headline: block('headline', {
    label,
    lead: text.optional(),
    accent: text.optional(),
    sub: text.optional(),
  }),
  facts: block('facts', { title: text.optional(), bind }),
  key_values: block('key_values', {
    title: text.optional(),
    items: z.array(z.strictObject({ label, bind: FactBinding })).min(1),
  }),
  read_note: block('read_note', { by: text, bind }),
  evidence: block('evidence', { bind }),
  message_quote: block('message_quote', { subjects: subjectRefs }),
  options: block('options', { title: text.optional(), note: text.optional(), subjects: subjectRefs }),
  job_table: block('job_table', {
    title: text.optional(),
    columns: z.array(label).min(1),
    subjects: subjectRefs,
  }),
  count_tiles: block('count_tiles', {
    tiles: z.array(z.strictObject({ label, bind: FactBinding })).min(1),
  }),
  bar_counts: block('bar_counts', {
    bars: z.array(z.strictObject({ label, bind: FactBinding })).min(1),
  }),
  step_timeline: block('step_timeline', { subjects: subjectRefs }),
  checklist: block('checklist', { subjects: subjectRefs }),
  proof_slots: block('proof_slots', { slots: z.array(label).min(1), subjects: subjectRefs }),
  parts_list: block('parts_list', { subjects: subjectRefs }),
  /** The one block that shows money, so a role check can refuse it by name. */
  price_summary: block('price_summary', { title: text.optional(), bind, subjects: subjectRefs }),
} as const;

export type BlockName = keyof typeof BLOCK_SCHEMAS;
export const BLOCK_NAMES = Object.keys(BLOCK_SCHEMAS) as BlockName[];

/** The one strict schema of the closed catalogue. */
export const ScreenBlock = z.discriminatedUnion(
  'block',
  Object.values(BLOCK_SCHEMAS) as unknown as [
    (typeof BLOCK_SCHEMAS)['headline'],
    ...(typeof BLOCK_SCHEMAS)[BlockName][],
  ],
);
export type ScreenBlock = z.infer<typeof ScreenBlock>;

export const ViewSpec = z.strictObject({
  surface: z.enum(SCREEN_SURFACES),
  role: z.enum(ROLES),
  subjects: z.array(SubjectRef),
  version: z.number().int().min(1),
  blocks: z.array(ScreenBlock),
});
export type ViewSpec = z.infer<typeof ViewSpec>;

/* ---- the checks ---- */

/**
 * What the owner's projection says about who is looking: their role in `business` and the subjects
 * that role may read. The checks trust nothing the spec or view says about either.
 */
export interface TrustedProjection {
  business: string;
  role: Role;
  readable: readonly SubjectRef[];
  /**
   * The display copy the owner approved for this role, fixed by the owner and never derived from the
   * value being checked. A role that never sees a price is shown only copy listed here, so a price
   * cannot ride in a label, note, answer or free-text fact.
   */
  approvedCopy: readonly string[];
}

/** Roles whose view never shows a price: Found Work's rule that only the payer sees one. */
export const NO_PRICE_ROLES: readonly Role[] = ['contractor', 'tenant'];

/** A fact is a price when its field is money in pence, or is the quote's preview of one. */
export function isPriceFact(name: string): boolean {
  return /_pence$/.test(name) || name === 'quote.preview' || name === 'quote.lines';
}

export type ViewIssueCode =
  | 'bad_shape'
  | 'unknown_block'
  | 'price_in_role_view'
  | 'role_mismatch'
  | 'foreign_subject'
  | 'unreadable_subject'
  | 'unlisted_subject'
  | 'unapproved_copy';

export interface ViewIssue {
  code: ViewIssueCode;
  /** Where in the value, such as `blocks[2].subjects[0]`. */
  at: string;
  message: string;
}

export type ViewSpecCheck = { ok: true; spec: ViewSpec } | { ok: false; issues: ViewIssue[] };
export type ScreenViewCheck = { ok: true; view: ScreenView } | { ok: false; issues: ViewIssue[] };

const refKey = (ref: SubjectRef) => `${ref.business}\u0000${ref.id}`;

function shapeIssues(error: z.ZodError, skip: ReadonlySet<number> = new Set()): ViewIssue[] {
  return error.issues
    .filter((i) => !(i.path[0] === 'blocks' && typeof i.path[1] === 'number' && skip.has(i.path[1])))
    .map((i) => {
      // Answer keys are the payer's own words, so a shape error reports the answers object, never a key under it; strict-object messages name the rejected keys, so they are replaced.
      const answers = i.path.indexOf('answers');
      const path = answers >= 0 ? i.path.slice(0, answers + 1) : i.path;
      const message = i.code === 'unrecognized_keys' ? 'undeclared field' : i.message;
      return { code: 'bad_shape' as const, at: path.join('.') || 'value', message };
    });
}

class Refs {
  readonly issues: ViewIssue[] = [];
  private readable: Set<string>;
  constructor(private projection: TrustedProjection) {
    this.readable = new Set(projection.readable.map(refKey));
  }
  /** A reference must be of the viewer's business and one of the subjects the projection lets them read. */
  check(ref: SubjectRef, at: string) {
    if (ref.business !== this.projection.business)
      this.issues.push({
        code: 'foreign_subject',
        at,
        message: `subject ${ref.id} belongs to another business`,
      });
    else if (!this.readable.has(refKey(ref)))
      this.issues.push({
        code: 'unreadable_subject',
        at,
        message: `subject ${ref.id} is not readable by this viewer`,
      });
  }
  checkId(subjectId: string, at: string) {
    this.check({ business: this.projection.business, id: subjectId }, at);
  }
}

/** Each binding with the path it has in the block, so a refusal names a place that exists. */
function bindingsOf(b: ScreenBlock): { path: string; binding: FactBinding }[] {
  const out: { path: string; binding: FactBinding }[] = [];
  if ('bind' in b && Array.isArray(b.bind))
    b.bind.forEach((x, j) => out.push({ path: `bind[${j}]`, binding: x }));
  if ('items' in b) b.items.forEach((x, j) => out.push({ path: `items[${j}].bind`, binding: x.bind }));
  if ('tiles' in b) b.tiles.forEach((x, j) => out.push({ path: `tiles[${j}].bind`, binding: x.bind }));
  if ('bars' in b) b.bars.forEach((x, j) => out.push({ path: `bars[${j}].bind`, binding: x.bind }));
  return out;
}

type Located = { path: string; copy: string };

/** The static display strings of a block, with their paths: everything but its name, subjects and bindings. */
function specCopies(b: ScreenBlock): Located[] {
  const out: Located[] = [];
  const walk = (v: unknown, path: string) => {
    if (typeof v === 'string') out.push({ path, copy: v });
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === 'object')
      for (const [k, x] of Object.entries(v))
        if (!['block', 'bind', 'subjects'].includes(k)) walk(x, path ? `${path}.${k}` : k);
  };
  walk(b, '');
  return out;
}
export const specCopyOf = (b: ScreenBlock): string[] => specCopies(b).map((c) => c.copy);

/** Fact fields that hold an identifier or a timestamp, not words a person reads. */
const NON_COPY_FACT_FIELDS = new Set([
  'current_holder',
  'current_owner',
  'owner',
  'terms_id',
  'id',
  'visible_subject',
  'subjects',
  'current_starts_at',
  'current_ends_at',
  'evidence',
  'verified_evidence',
  'photo',
]);

/** The display strings of a view with their paths: labels, obligation copy, and every free-text fact value. */
function viewCopies(view: ScreenView): Located[] {
  const out: Located[] = [];
  view.subjects.forEach((s, i) => {
    const at = `subjects[${i}]`;
    out.push({ path: `${at}.label`, copy: s.label });
    const walk = (v: unknown, path: string, field: string) => {
      if (typeof v === 'string') {
        if (!NON_COPY_FACT_FIELDS.has(field)) out.push({ path, copy: v });
      } else if (Array.isArray(v)) v.forEach((x, j) => walk(x, `${path}[${j}]`, field));
      else if (v && typeof v === 'object')
        for (const [k, x] of Object.entries(v)) {
          // An answer's key is owner words too, but a refusal names the answers object, never the key.
          if (field === 'answers') out.push({ path, copy: k });
          walk(x, field === 'answers' ? path : `${path}.${k}`, field === 'answers' ? field : k);
        }
    };
    walk(s.facts, `${at}.facts`, '');
  });
  view.obligations.forEach((o, i) => {
    if (o.nextAction) out.push({ path: `obligations[${i}].nextAction.label`, copy: o.nextAction.label });
    if (o.closingEvidence) out.push({ path: `obligations[${i}].closingEvidence`, copy: o.closingEvidence });
  });
  return out;
}
export const viewCopyOf = (view: ScreenView): string[] => viewCopies(view).map((c) => c.copy);

/**
 * The one check on a layout proposal before anything draws it. The role and the readable subjects
 * are the projection's, so a spec that claims another role, names a subject the viewer cannot read
 * or one of another business is refused wherever the reference appears.
 */
export function checkViewSpec(input: unknown, projection: TrustedProjection): ViewSpecCheck {
  const unknown: ViewIssue[] = [];
  const unknownIndexes = new Set<number>();
  const blocks = (input as { blocks?: unknown } | null)?.blocks;
  if (Array.isArray(blocks))
    blocks.forEach((raw, i) => {
      const name = (raw as { block?: unknown } | null)?.block;
      if (typeof name === 'string' && !(BLOCK_NAMES as string[]).includes(name)) {
        unknownIndexes.add(i);
        unknown.push({
          code: 'unknown_block',
          at: `blocks[${i}]`,
          message: `${name} is not in the catalogue`,
        });
      }
    });
  const parsed = ViewSpec.safeParse(input);
  const issues = [...unknown, ...(parsed.success ? [] : shapeIssues(parsed.error, unknownIndexes))];
  if (!parsed.success || unknown.length) return { ok: false, issues };

  const spec = parsed.data;
  const refs = new Refs(projection);
  if (spec.role !== projection.role)
    issues.push({
      code: 'role_mismatch',
      at: 'role',
      message: `the spec says ${spec.role}; the viewer is ${projection.role}`,
    });
  const listed = new Set(spec.subjects.map(refKey));
  spec.subjects.forEach((ref, i) => refs.check(ref, `subjects[${i}]`));
  const restricted = NO_PRICE_ROLES.includes(projection.role);
  const approved = new Set(projection.approvedCopy);
  spec.blocks.forEach((b, i) => {
    const at = `blocks[${i}]`;
    const listedCheck = (ref: SubjectRef, where: string) => {
      refs.check(ref, where);
      if (ref.business === projection.business && !listed.has(refKey(ref)))
        issues.push({
          code: 'unlisted_subject',
          at: where,
          message: `subject ${ref.id} is not among the spec's subjects`,
        });
    };
    if ('subjects' in b) b.subjects.forEach((ref, j) => listedCheck(ref, `${at}.subjects[${j}]`));
    const bindings = bindingsOf(b);
    bindings.forEach((x) => listedCheck(x.binding.subject, `${at}.${x.path}.subject`));
    if (!restricted) return;
    if (b.block === 'price_summary' || bindings.some((x) => isPriceFact(x.binding.fact)))
      issues.push({
        code: 'price_in_role_view',
        at,
        message: `a ${projection.role} view never shows a price`,
      });
    for (const c of specCopies(b))
      if (!approved.has(c.copy))
        issues.push({
          code: 'unapproved_copy',
          at: `${at}.${c.path}`,
          message: `display copy is not approved for ${projection.role}`,
        });
  });
  issues.push(...refs.issues);
  return issues.length ? { ok: false, issues } : { ok: true, spec };
}

/**
 * The same refusals for the values a view carries. A restricted role's view holds no price fact by
 * name; every subject reference, including the ones inside facts, is checked against the projection.
 */
export function checkScreenView(input: unknown, projection: TrustedProjection): ScreenViewCheck {
  const parsed = ScreenView.safeParse(input);
  if (!parsed.success) return { ok: false, issues: shapeIssues(parsed.error) };
  const view = parsed.data;
  const issues: ViewIssue[] = [];
  const refs = new Refs(projection);
  if (view.business !== projection.business)
    issues.push({ code: 'foreign_subject', at: 'business', message: 'the view is for another business' });
  if (view.role !== projection.role)
    issues.push({
      code: 'role_mismatch',
      at: 'role',
      message: `the view says ${view.role}; the viewer is ${projection.role}`,
    });
  const restricted = NO_PRICE_ROLES.includes(projection.role);
  const listed = new Set(view.subjects.map(refKey));
  if (restricted) {
    const approved = new Set(projection.approvedCopy);
    for (const c of viewCopies(view))
      if (!approved.has(c.copy))
        issues.push({
          code: 'unapproved_copy',
          at: c.path,
          message: `display copy is not approved for ${projection.role}`,
        });
  }
  view.subjects.forEach((subject, i) => {
    const at = `subjects[${i}]`;
    refs.check(subject, at);
    subject.facts.view?.subjects?.forEach((sid, j) => refs.checkId(sid, `${at}.facts.view.subjects[${j}]`));
    if (subject.facts.visit?.id) refs.checkId(subject.facts.visit.id, `${at}.facts.visit.id`);
    if (subject.facts.picker?.visible_subject)
      refs.checkId(subject.facts.picker.visible_subject, `${at}.facts.picker.visible_subject`);
    if (!restricted) return;
    for (const family of Object.keys(subject.facts) as SubjectFactFamily[])
      for (const field of Object.keys(subject.facts[family] ?? {}))
        if (isPriceFact(`${family}.${field}`))
          issues.push({
            code: 'price_in_role_view',
            at: `${at}.facts.${family}.${field}`,
            message: `a ${projection.role} view never shows a price`,
          });
  });
  view.obligations.forEach((o, i) =>
    o.subjects.forEach((ref, j) => {
      const at = `obligations[${i}].subjects[${j}]`;
      refs.check(ref, at);
      if (ref.business === projection.business && !listed.has(refKey(ref)))
        issues.push({
          code: 'unlisted_subject',
          at,
          message: `subject ${ref.id} is not among the view's subjects`,
        });
    }),
  );
  issues.push(...refs.issues);
  return issues.length ? { ok: false, issues } : { ok: true, view };
}
