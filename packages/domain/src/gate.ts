/**
 * The scoping gate (PRD.md section 6, requirement 12; WORK-PACKAGES.md WP4): whether a case's brief
 * is complete enough for the quote agent to draft from. It passes when every field its category
 * requires is on the brief at or above that field's confidence threshold, or when Ben has marked
 * the case scoped. An odd_jobs brief or any multi-job list also requires, for each listed job, the fields
 * its own kind of work needs (`requiredFields`), so three doors, two curtain poles and a room to
 * paint are each scoped before the postcode is asked and the quote drafted. Otherwise it fails and names what is missing, with the evidence that would
 * settle each field (a photo, a measurement or an answer), so the lead agent asks for exactly that.
 *
 * A field the taxonomy settles by a photo is not met by a reading of words alone: from words it
 * needs the customer's explicit answer (`EXPLICIT_ANSWER_CONFIDENCE`), whatever its own threshold
 * (the local messaging bench, 23 Oct 2026: "Its just a normal door" was recorded as an internal
 * door at 0.75 and cleared door_type's 0.7, so the photo was never needed).
 *
 * A photo is asked for once (the lead agent's prompt). Once that ask is spent, because the customer
 * has written since without sending one (`photoAskSpent`), a field the taxonomy settles by a photo
 * no longer holds the initial gate pass (never a reopen): it is taken from their description
 * (`fromDescription`), and the quote states it as an assumption the handyman checks on arrival (the local messaging bench, 25 Oct
 * 2026: a fence panel case asked once for a photo of the posts, none came, and the case sat
 * unquoted with post_condition the only field missing). So is one the customer answered in words when
 * we asked (`answered`), however unsure their answer: it is never asked again (the sweep of 5 Nov
 * 2026, s013: "think its chipboard" did not meet door_type, the question was repeated and the case
 * went to Ben with no quote).
 *
 * The question budget starts at five (the taxonomy's `questionBudget`), one more for each job on a
 * list scoped against its own kind of work (`questionBudgetOf`): while questions remain the
 * next step is to ask; once it is spent the next step is to offer a call or a site visit.
 *
 * The quoter's feedback reopens the gate (`reopenGate`): the quote agent's high-impact open
 * questions put back only the fields they are about, and the gate then asks for nothing else. A
 * reopened field is met only by evidence recorded after the reopen (a later brief revision), so
 * the answer that left the quoter unsure cannot close it again. A reopen keeps the case's remaining budget.
 * A question about a detail the taxonomy assumes (`assumedFields`) never reopens it: the quote states
 * the assumption and the handyman checks it on arrival (the local messaging bench, 5 Nov 2026: a
 * curtain pole case was drafted, asked what the wall was, and drafted again).
 * In a home the case says is a new build, a wall is one of those details: assumed plasterboard.
 *
 * The rules are data: the taxonomy (`GATE_TAXONOMY` in @handy-os/contracts, a versioned file
 * reviewed like code). The shapes here are structural because this package imports nothing.
 * Pure: the caller records the verdict (`recordGateDecision` in @handy-os/desk).
 */

/** How a field is settled: what the lead agent asks the customer for. */
export type GateEvidence = 'photo' | 'measurement' | 'answer';

/** One field a category requires, with the confidence it must reach. */
export interface GateFieldRule {
  key: string;
  label: string;
  evidence: GateEvidence;
  minConfidence: number;
  values?: string[];
  /** A hidden detail the price turns on (ruling 268): asked once and tracked, never required (`hiddenDetails`). */
  optional?: boolean;
  /** The words, as a case-blind pattern, that show a question or a message is about the hidden detail. */
  askMatch?: string;
  /** The jobs, as a case-blind pattern over their words, the hidden detail applies to; every job when absent. */
  whenJob?: string;
  /**
   * What the quote says it assumes while the detail is not on the brief ("Assumes solid brick or
   * block wall"): the detail is then not asked about, by the lead or by the quoter (`assumedFields`).
   */
  assume?: string;
  /** The customer's words, as a case-blind pattern, that put the assumed detail in doubt, so it is asked once. */
  askWhenSaid?: string;
  /** Other words for one of `values`, each the value it is recorded as (`listedValue`). */
  valueAliases?: Readonly<Record<string, string>>;
  /**
   * What a new build settles: while the detail is not on the brief it is assumed rather than asked,
   * the quote says `assume`, and a question fitting `askMatch` is about it.
   */
  newBuild?: { value: string; assume: string; askMatch: string };
  questionJobs?: readonly string[];
}

export interface GateCategoryRule {
  id: string;
  fields: readonly GateFieldRule[];
  /** The words, as a case-blind pattern, that make one job on a list this category's kind of work. */
  jobMatch?: string;
  /** The fields a job of this kind still needs when it is one of several on a list. */
  listFields?: readonly string[];
  /** A list category: each job on its list is scoped against its own kind's `listFields`. */
  scopeEachJob?: boolean;
  /** On a list category, the fields needed only while a listed job matches no kind of work. */
  otherJobFields?: readonly string[];
}

/** The parts of the taxonomy the gate reads. */
export interface GateRules {
  version: number;
  questionBudget: number;
  /** The open-question impacts that reopen the gate. */
  reopenImpacts: readonly string[];
  /** The threshold for a reopened field the taxonomy does not name for the category. */
  reopenMinConfidence: number;
  categories: readonly GateCategoryRule[];
}

/** A detail only a trade can judge, and what the quote says in place of asking about it. */
export interface TradeDetailRule {
  askMatch: string;
  assume: string;
}

/** A field as the brief holds it: the value, how sure the agent is of it, and the brief revision it was recorded at. */
export interface GateBriefField {
  value: unknown;
  confidence: number;
  revision?: number | null;
  /** Its evidence is words alone, no photo or video. Absent when the caller does not know, which reads as shown. */
  wordsOnly?: boolean;
  /**
   * The customer gave it in words in answer to a question of ours, with the one photo or video ask no
   * longer open. A photo field then stands as they described it, hedged or not.
   */
  answered?: boolean;
}

/**
 * The confidence of a fact the customer stated outright, the lead agent's own line between an
 * explicit answer and an inference (its prompt: "an explicit, unambiguous statement or transcript
 * answer warrants confidence at or above 0.9").
 */
export const EXPLICIT_ANSWER_CONFIDENCE = 0.9;

/**
 * The answers every listed field takes besides its own terms: one outside the list, and the
 * customer not knowing (contracts' `GATE_OPEN_VALUES`, which adds them to each listed field). The
 * handyman confirms either on arrival, so the quoter's question about such a field is the quote's
 * assumption and never sends it back to the customer (the sweep rerun, 26 Oct 2026: a wall the
 * customer could not name was reopened, promised a quote on every turn and never drafted).
 */
export const OPEN_FIELD_VALUES: readonly string[] = ['other', 'not_known'];

/** The fields the quoter's questions put back, at the brief revision the reopen was made at. */
export interface GateReopen {
  fields: readonly GateFieldRule[];
  atRevision: number;
}

/** What the gate reads from a case's brief. */
export interface GateBriefInput {
  category: string | null;
  fields: Readonly<Record<string, GateBriefField>>;
  questionsAsked: number;
  benMarkedScoped?: boolean;
  reopened?: GateReopen | null;
  /** The one photo or video ask was made and the customer has written since without sending one. */
  photoAskSpent?: boolean;
  /** The home is a new build, as the customer or the case's record says (`newBuildSaid`). */
  newBuild?: boolean;
}

export interface GateMissingField {
  key: string;
  label: string;
  evidence: GateEvidence;
  minConfidence: number;
  /** The confidence the brief holds, or null when the field is absent (or, when reopened, older than the reopen). */
  confidence: number | null;
}

export type GateReason =
  'fields_met' | 'ben_marked_scoped' | 'fields_missing' | 'budget_exhausted' | 'unknown_category';

/** What follows: draft the quote, ask the next question, offer a call or a visit, or hand to Ben. */
export type GateNext = 'quote' | 'ask' | 'offer_call_or_visit' | 'ben';

export interface GateResult {
  verdict: 'pass' | 'fail';
  reason: GateReason;
  next: GateNext;
  category: string | null;
  taxonomyVersion: number;
  /** In the taxonomy's order. Empty on a pass. */
  missing: GateMissingField[];
  /** Questions left in the case's budget, never below zero. */
  questionsRemaining: number;
  /** True when the gate was judged on a reopen's fields only. */
  reopened: boolean;
  /**
   * The photo fields taken from the customer's description, because no photo came after the one ask
   * or because they answered in words when asked, in the taxonomy's order. Absent when there are none.
   */
  fromDescription?: GateMissingField[];
}

export function categoryRule(rules: GateRules, category: string | null): GateCategoryRule | null {
  return (category && rules.categories.find((c) => c.id === category)) || null;
}

/** One listed job and the category whose kind of work it is, if any. */
export interface ListedJob {
  job: string;
  position: number;
  occurrence: number;
  category: GateCategoryRule | null;
}

/** The kinds a job's opening words decide, ahead of any thing it names: a shed assembled is no flat-pack. */
const LEADING_ACTIONS: readonly string[] = ['painting', 'garden_building', 'flat_pack'];

/**
 * Jobs separated by semicolons in job_type; odd_jobs also scopes a single listed job. A leading
 * painting, garden-building or assembly action wins over object matches, otherwise the first matching
 * category supplies the kind.
 * Empty for a single job outside a list category.
 */
export function listedJobs(
  rules: Pick<GateRules, 'categories'>,
  category: string | null,
  jobType: unknown,
): ListedJob[] {
  const list = categoryRule(rules as GateRules, category);
  if (!list || typeof jobType !== 'string') return [];
  const jobs = jobType
    .split(';')
    .map((job) => job.trim())
    .filter(Boolean);
  if (!list.scopeEachJob && jobs.length < 2) return [];
  return jobs.map((job, index, jobs) => ({
    job,
    position: index + 1,
    occurrence:
      jobs.slice(0, index).filter((previous) => previous.toLowerCase() === job.toLowerCase()).length + 1,
    category:
      rules.categories.find(
        (c) =>
          LEADING_ACTIONS.includes(c.id) && c.jobMatch && new RegExp(c.jobMatch, 'i').exec(job)?.index === 0,
      ) ??
      rules.categories.find((c) => !c.scopeEachJob && c.jobMatch && new RegExp(c.jobMatch, 'i').test(job)) ??
      null,
  }));
}

export function jobFieldKey(key: string, job: string, occurrence = 1): string {
  let id = 14695981039346656037n;
  for (const c of job.trim().toLowerCase())
    id = BigInt.asUintN(64, (id ^ BigInt(c.codePointAt(0)!)) * 1099511628211n);
  return `${key}__${id.toString(16)}${occurrence > 1 ? `_${occurrence}` : ''}`;
}

export function invalidatedJobFields(
  rules: Pick<GateRules, 'categories'>,
  brief: Pick<GateBriefInput, 'category' | 'fields'>,
  jobType: unknown,
): string[] {
  const before = listedJobs(rules, brief.category, brief.fields.job_type?.value);
  const after = listedJobs(rules, brief.category, jobType);
  const uncertain = before.filter(
    ({ job }) =>
      after.filter((j) => j.job.toLowerCase() === job.toLowerCase()).length <
      before.filter((j) => j.job.toLowerCase() === job.toLowerCase()).length,
  );
  const category = categoryRule(rules as GateRules, brief.category);
  const unscoped =
    !before.length && after.length && !category?.scopeEachJob
      ? (category?.fields.filter((f) => f.key !== 'job_type').map((f) => f.key) ?? [])
      : [];
  return Object.keys(brief.fields).filter(
    (key) =>
      unscoped.includes(key) || uncertain.some((j) => key.endsWith(jobFieldKey('', j.job, j.occurrence))),
  );
}

/**
 * The fields a brief's category requires: its own, and on odd_jobs or any multi-job list each job's
 * `listFields` from its own kind of work, once each, in the order the jobs were listed. A list's
 * `otherJobFields` (the details of a job no kind matches) are required while any listed job, or the
 * list itself before it names one, matches no kind: a list is never complete on its jobs and
 * materials alone. A detail a new build settles is not required while the brief has none.
 */
export function requiredFields(
  rules: Pick<GateRules, 'categories'>,
  brief: Pick<GateBriefInput, 'category' | 'fields' | 'newBuild'>,
): GateFieldRule[] {
  return fieldsForBrief(rules, brief, true).filter((rule) => !newBuildSettles(brief, rule));
}

export function acceptedFields(
  rules: Pick<GateRules, 'categories'>,
  brief: Pick<GateBriefInput, 'category' | 'fields'>,
): GateFieldRule[] {
  return fieldsForBrief(rules, brief, false);
}

function fieldsForBrief(
  rules: Pick<GateRules, 'categories'>,
  brief: Pick<GateBriefInput, 'category' | 'fields'>,
  requiredOnly: boolean,
): GateFieldRule[] {
  const category = categoryRule(rules as GateRules, brief.category);
  if (!category) return [];
  const jobs = listedJobs(rules, brief.category, brief.fields.job_type?.value);
  const list = jobs.length ? (rules.categories.find((c) => c.scopeEachJob) ?? category) : category;
  const other = new Set(list.otherJobFields ?? []);
  // On a list, the list's own hidden details belong to its jobs of no kind, never to the list itself.
  const fields = list.fields.filter(
    (f) =>
      !(f.optional && (requiredOnly || list.scopeEachJob)) &&
      (!jobs.length || (list.scopeEachJob ? !other.has(f.key) && !f.optional : f.key === 'job_type')),
  );
  for (const { job, position, occurrence, category: kind } of jobs) {
    const source = kind?.listFields
      ? kind.fields
      : list.fields.filter((f) => other.has(f.key) || (!requiredOnly && f.optional));
    for (const rule of source) {
      if (
        rule.key === 'job_type' ||
        (requiredOnly && kind?.listFields && !kind.listFields.includes(rule.key))
      )
        continue;
      fields.push({
        ...rule,
        key: jobFieldKey(rule.key, job, occurrence),
        label: `Job ${position} (${job}): ${rule.label}`,
      });
    }
  }
  return fields;
}

/** The hidden details one job's price turns on: at most one of them is asked about (ruling 268). */
export interface HiddenDetails {
  job: string | null;
  position: number | null;
  fields: GateFieldRule[];
}

/**
 * The hidden details each of the brief's jobs has (the taxonomy's `optional` fields, since version
 * 7), keyed as the brief records them: on a list, each job's own kind's or, for a job of no kind,
 * the list's, with the job's suffix. A detail with `whenJob` applies only to a job whose words fit
 * it. They never hold the gate (`requiredFields` leaves them out); the lead asks about one per job,
 * once, before the postcode or as its one question after it. Empty with no category.
 */
export function hiddenDetails(
  rules: Pick<GateRules, 'categories'>,
  brief: Pick<GateBriefInput, 'category' | 'fields' | 'newBuild'>,
): HiddenDetails[] {
  const category = categoryRule(rules as GateRules, brief.category);
  if (!category) return [];
  const applies = (rule: GateFieldRule, job: string) =>
    !!rule.optional && !(brief.newBuild && rule.newBuild) && fitsJob(rule, job);
  const jobs = listedJobs(rules, brief.category, brief.fields.job_type?.value);
  if (!jobs.length) {
    const job = typeof brief.fields.job_type?.value === 'string' ? brief.fields.job_type.value : '';
    const fields = category.fields.filter((rule) => applies(rule, job));
    return fields.length ? [{ job: job || null, position: null, fields }] : [];
  }
  const list = rules.categories.find((c) => c.scopeEachJob) ?? category;
  return jobs.flatMap(({ job, position, occurrence, category: kind }) => {
    const fields = (kind?.listFields ? kind.fields : list.fields)
      .filter((rule) => applies(rule, job))
      .map((rule) => ({
        ...rule,
        key: jobFieldKey(rule.key, job, occurrence),
        label: `Job ${position} (${job}): ${rule.label}`,
      }));
    return fields.length ? [{ job, position, fields }] : [];
  });
}

const fitsJob = (rule: GateFieldRule, job: string): boolean =>
  !rule.whenJob || new RegExp(rule.whenJob, 'i').test(job);

/** Not on the brief, or there as not known (the listed value, or the lead's let-go words). */
const unrecorded = (field: Pick<GateBriefField, 'value'> | undefined): boolean =>
  !field ||
  field.value === null ||
  field.value === undefined ||
  field.value === '' ||
  field.value === 'not_known' ||
  field.value === 'not known';

const newBuildSettles = (brief: Pick<GateBriefInput, 'fields' | 'newBuild'>, rule: GateFieldRule): boolean =>
  !!brief.newBuild && !!rule.newBuild && unrecorded(brief.fields[rule.key]);

/**
 * The details the quote assumes rather than asks (the taxonomy's `assume`, since version 8, and its
 * `newBuild` on a new build, since version 11), keyed as the brief records them: each one the brief's
 * category or its listed jobs carry that is not on the brief, or is there as not known. One the
 * customer has answered is no longer assumed.
 */
export function assumedFields(
  rules: Pick<GateRules, 'categories'>,
  brief: Pick<GateBriefInput, 'category' | 'fields' | 'newBuild'>,
): GateFieldRule[] {
  const jobs = listedJobs(rules, brief.category, brief.fields.job_type?.value);
  const jobType = brief.fields.job_type?.value;
  const jobOf = (key: string) =>
    jobs.find(({ job, occurrence }) => key.endsWith(jobFieldKey('', job, occurrence)))?.job ??
    (typeof jobType === 'string' ? jobType : '');
  return acceptedFields(rules, brief)
    .flatMap((rule) => {
      if (newBuildSettles(brief, rule))
        return fitsJob(rule, jobOf(rule.key))
          ? [{ ...rule, assume: rule.newBuild!.assume, askMatch: rule.askMatch ?? rule.newBuild!.askMatch }]
          : [];
      return rule.assume && unrecorded(brief.fields[rule.key]) ? [rule] : [];
    })
    .map((rule) => (jobs.length > 1 ? { ...rule, questionJobs: jobs.map((j) => j.job) } : rule));
}

/**
 * Whether these statements, oldest first, say the home is a new build: the latest one that says it
 * is, or that it is not, decides. Null when none speaks of it.
 */
export function newBuildSaid(
  rules: { newBuild: { said: string; denied: string } },
  statements: readonly string[],
): boolean | null {
  const said = new RegExp(rules.newBuild.said, 'i');
  const denied = new RegExp(rules.newBuild.denied, 'i');
  const latest = statements.findLast((words) => denied.test(words) || said.test(words));
  return latest === undefined ? null : !denied.test(latest);
}

/** The recorded value a listed field's answer stands for: the taxonomy's, where it names one (brick is a solid wall). */
export function listedValue<V>(rule: Pick<GateFieldRule, 'valueAliases'> | undefined, value: V): V | string {
  return (typeof value === 'string' && rule?.valueAliases?.[value.trim().toLowerCase()]) || value;
}

/** The trade-only details a question asks about; none for a question a customer can judge. */
export function tradeDetailsAsked(
  rules: { tradeDetails: readonly TradeDetailRule[] },
  question: string,
): TradeDetailRule[] {
  return rules.tradeDetails.filter((detail) => new RegExp(detail.askMatch, 'i').test(question));
}

/**
 * Whether a quoter's question is about one of these fields: it names the field (or, on a list, the
 * field of one of its jobs), or its words fit the field's `askMatch` when no field is named or the
 * field is `assumption` or `assumptions`. A specific other field never uses text fallback. An explicit
 * per-job key controls ownership. Otherwise, on a job list, singular/plural word stems must identify
 * exactly one owning job before a field name or text match can apply.
 */
export function questionAbout(
  question: Pick<QuoterOpenQuestion, 'question' | 'field'>,
  fields: readonly GateFieldRule[],
): boolean {
  const raw = question.field?.trim().toLowerCase() ?? '';
  const named = gateFieldSlug(raw);
  return fields.some((rule) => {
    if (raw.includes('__')) return raw === rule.key;
    if (rule.questionJobs) {
      const stems = (text: string) =>
        (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).map((word) => word.replace(/s$/, ''));
      const words = new Set(stems(question.question));
      const scores = rule.questionJobs.map((job) => ({
        job,
        score: stems(job)
          .filter(
            (word) =>
              !['fit', 'a', 'the', 'on', 'in', 'up', 'put', 'install', 'mount', 'hang'].includes(word),
          )
          .filter((word) => words.has(word)).length,
      }));
      const best = Math.max(...scores.map((j) => j.score));
      const owners = scores.filter((j) => j.score === best);
      if (best === 0 || owners.length !== 1 || !rule.key.endsWith(jobFieldKey('', owners[0]!.job)))
        return false;
    }
    return (
      (!!named && (rule.key === named || rule.key.startsWith(`${named}__`))) ||
      (['', 'assumption', 'assumptions'].includes(raw) &&
        !!rule.askMatch &&
        new RegExp(rule.askMatch, 'i').test(question.question))
    );
  });
}

/**
 * Questions a customer may be asked about each job they add once their quote has been sent (the
 * captain, HAO-846): the 5 of the scoping budget belong to the questions before the first quote.
 */
export const ADDED_JOB_QUESTIONS = 2;

/**
 * The questions a case may ask before a call or a visit: the taxonomy's budget, and one more for
 * each job on a list that is scoped against its own kind of work.
 */
export function questionBudgetOf(
  rules: Pick<GateRules, 'categories' | 'questionBudget'>,
  brief: Pick<GateBriefInput, 'category' | 'fields'>,
  base: number = rules.questionBudget,
): number {
  return (
    base +
    listedJobs(rules, brief.category, brief.fields.job_type?.value).filter((j) => j.category?.listFields)
      .length
  );
}

function fieldMet(rule: GateFieldRule, field: GateBriefField | undefined, after: number | null): boolean {
  if (!field || field.value === null || field.value === undefined || field.value === '') return false;
  if (after !== null && (field.revision ?? -Infinity) <= after) return false;
  const words = rule.evidence === 'photo' && field.wordsOnly === true;
  return (
    field.confidence >=
    (words ? Math.max(rule.minConfidence, EXPLICIT_ANSWER_CONFIDENCE) : rule.minConfidence)
  );
}

/** The gate's verdict on a brief. */
export function gate(rules: GateRules, brief: GateBriefInput): GateResult {
  const reopen = brief.reopened ?? null;
  const asked = Math.max(0, brief.questionsAsked);
  const questionsRemaining = Math.max(0, questionBudgetOf(rules, brief) - asked);
  const base = {
    category: brief.category,
    taxonomyVersion: rules.version,
    questionsRemaining,
    reopened: reopen !== null,
  };
  if (brief.benMarkedScoped)
    return { ...base, verdict: 'pass', reason: 'ben_marked_scoped', next: 'quote', missing: [] };
  const category = categoryRule(rules, brief.category);
  if (!category && !reopen)
    return { ...base, verdict: 'fail', reason: 'unknown_category', next: 'ben', missing: [] };
  const required = reopen ? reopen.fields : requiredFields(rules, brief);
  const after = reopen ? reopen.atRevision : null;
  const missing = required
    .filter((rule) => !fieldMet(rule, brief.fields[rule.key], after))
    .map((rule) => {
      const field = brief.fields[rule.key];
      return {
        key: rule.key,
        label: rule.label,
        evidence: rule.evidence,
        minConfidence: rule.minConfidence,
        confidence:
          field && (after === null || (field.revision ?? -Infinity) > after) ? field.confidence : null,
      };
    });
  // A reopen asks for fresh evidence on its fields, so only a first pass takes a photo field as described.
  const described = reopen
    ? []
    : missing.filter(
        (f) => f.evidence === 'photo' && (brief.photoAskSpent || brief.fields[f.key]?.answered === true),
      );
  const open = missing.filter((f) => !described.includes(f));
  const judged = { ...base, missing: open, ...(described.length ? { fromDescription: described } : {}) };
  if (!open.length) return { ...judged, verdict: 'pass', reason: 'fields_met', next: 'quote' };
  return questionsRemaining > 0
    ? { ...judged, verdict: 'fail', reason: 'fields_missing', next: 'ask' }
    : { ...judged, verdict: 'fail', reason: 'budget_exhausted', next: 'offer_call_or_visit' };
}

/** One of the quote agent's open questions, as the gate reads it (WP5 writes them). */
export interface QuoterOpenQuestion {
  /** A short identifier for the question, unique on the draft. */
  id: string;
  /** The question in the quoter's words. */
  question: string;
  impact: string;
  /** The brief field it is about, when it is about one. */
  field?: string | null;
}

export interface GateReopenResult {
  /** The brief with the reopen on it and Ben's mark cleared, or the brief unchanged when nothing reopened. */
  brief: GateBriefInput;
  /** The fields put back, in the order the questions came. Empty when nothing reopened. */
  reopened: GateFieldRule[];
  /** The questions below the reopen impact: they go to the handyman with the draft, not to the customer. */
  ignored: QuoterOpenQuestion[];
}

/** Words as a field key: lower case, runs of anything else as one underscore, at most 40 characters. */
export function gateFieldSlug(words: string): string {
  return words
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+/, '')
    .slice(0, 40)
    .replace(/_+$/, '');
}

export function resolveGateFieldKey(field: string, keys: readonly string[]): string | null {
  const exact = field.trim();
  return keys.find((key) => key === exact) ?? keys.find((key) => key === gateFieldSlug(exact)) ?? null;
}

export function isOpenGateField(
  field: string,
  fields: Readonly<Record<string, Pick<GateBriefField, 'value'>>>,
): boolean {
  const keys = Object.keys(fields);
  const exact = resolveGateFieldKey(field, keys);
  const matching = exact ? [exact] : keys.filter((key) => key.startsWith(`${gateFieldSlug(field)}__`));
  return (
    matching.length > 0 && matching.every((key) => OPEN_FIELD_VALUES.includes(String(fields[key]?.value)))
  );
}

/**
 * The brief's own notes, which a quoter's question never reopens under their name: the free-form
 * detail is every note the lead writes, so a reopened `detail` refused each later note as older than
 * the reopen and the case never reached ready (the sweep, 27 Oct 2026: s036 went to Ben).
 */
const RESERVED_BRIEF_KEYS: readonly string[] = ['detail', 'service_address', 'customer_timeframe'];

/**
 * The key a quoter's question reopens: the category's field when it names one, else what it names
 * as a slug (the quote agent may name a line, "Fit three internal doors", where it means a field),
 * else `open_question_<id>` (also for a name the brief's own notes hold). Never free text: the key is a
 * brief field and a decision-log argument.
 */
function reopenKey(fields: readonly GateFieldRule[], q: QuoterOpenQuestion): string {
  const named = gateFieldSlug(q.field ?? '');
  const own = resolveGateFieldKey(
    q.field ?? '',
    fields.map((field) => field.key),
  );
  if (own) return own;
  return /^[a-z]/.test(named) && !RESERVED_BRIEF_KEYS.includes(named)
    ? named
    : gateFieldSlug(`open_question_${q.id}`);
}

/**
 * Reopen the gate on the quoter's high-impact open questions. Each one puts back the field it is
 * about: the category's own rule when the taxonomy names that field, otherwise an answer the
 * customer gives (keyed by the field it names as a slug, or `open_question_<id>`). A field from an earlier
 * reopen that is still not met stays open. Reopening clears Ben's mark, because the quoter has
 * asked something the mark did not settle; Ben may mark the case scoped again. A question about a
 * detail the quote assumes, or one the customer could not say, reopens nothing.
 */
export function reopenGate(
  rules: GateRules,
  brief: GateBriefInput,
  questions: readonly QuoterOpenQuestion[],
  at: { revision: number },
): GateReopenResult {
  const reopening = questions.filter((q) => rules.reopenImpacts.includes(q.impact));
  const ignored = questions.filter((q) => !rules.reopenImpacts.includes(q.impact));
  if (!reopening.length) return { brief, reopened: [], ignored };
  const accepted = acceptedFields(rules, brief);
  const assumed = assumedFields(rules, brief);
  const fields = new Map<string, GateFieldRule>();
  const previous = brief.reopened;
  if (previous)
    for (const rule of previous.fields)
      if (!fieldMet(rule, brief.fields[rule.key], previous.atRevision)) fields.set(rule.key, rule);
  const reopened: GateFieldRule[] = [];
  for (const q of reopening) {
    const base = reopenKey(accepted, q);
    const canonical = accepted.find((f) => f.key === base);
    // What the quote assumes, or the customer could not say, is the handyman's to check on arrival.
    if (questionAbout(q, assumed) || isOpenGateField(q.field ?? '', brief.fields)) {
      ignored.push(q);
      continue;
    }
    let key = base;
    if (!canonical) {
      let collision = 0;
      while (
        (fields.has(key) && fields.get(key)!.label !== q.question) ||
        accepted.some((f) => f.key === key)
      ) {
        const id = gateFieldSlug(q.id).slice(0, 20) || 'question';
        const suffix = `_${id}${collision ? `_${collision}` : ''}`;
        key = `${base.slice(0, 40 - suffix.length).replace(/_+$/, '')}${suffix}`;
        collision++;
      }
    }
    const rule = canonical ?? {
      key,
      label: q.question,
      evidence: 'answer' as const,
      minConfidence: rules.reopenMinConfidence,
    };
    if (!reopened.some((r) => r.key === key)) reopened.push(rule);
    fields.set(key, rule);
  }
  // Every question was the quote's to assume: nothing is put back and Ben's mark stands.
  if (!reopened.length) return { brief, reopened: [], ignored };
  return {
    brief: {
      ...brief,
      benMarkedScoped: false,
      reopened: {
        fields: [...fields.values()],
        atRevision: at.revision,
      },
    },
    reopened,
    ignored,
  };
}
