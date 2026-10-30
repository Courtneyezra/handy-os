/**
 * The customer context reading (the segmentation design, slice 1): the rule that turns the evidence
 * on a case into a reading on two axes, whose property the job is in and what matters most to the
 * customer this time. The AI only records evidence (the customer's words, quoted, with how sure it
 * is) and code adds what it can observe; this decides. A reading that is not confident falls back to
 * the default (`own_home`, `none`), so nothing goes wrong when the desk is unsure.
 *
 * A reading changes how a quote is set out, never what it costs: nothing on the price side may read
 * it (the lint fence in eslint.config.mjs, and the price-parity tests).
 *
 * Pure. The closed vocabularies are @handy-os/contracts' (`CONTEXT_SIGNAL_KINDS`, `CONTEXT_PROPERTY`,
 * `CONTEXT_NEED`); domain imports no package, so the rules name them as strings and a test in
 * @handy-os/desk holds the two together.
 */

/** One piece of evidence as the reading weighs it. */
export interface ContextEvidence {
  id: string;
  kind: string;
  value: string | number | boolean;
  /** 0 to 1: the basis the AI gave mapped by code (said 0.95, hedged 0.7), or a fixed weight for an observed signal. */
  confidence: number;
}

/** One rule: a signal that supports an axis value, with how much. */
export interface ContextRule {
  kind: string;
  axis: 'property' | 'need';
  value: string;
  weight: number;
  /** For a numeric signal: the least and most value it counts at, inclusive. A boolean signal counts only when true. */
  between?: [number, number];
}

export interface CustomerContextRules {
  version: number;
  /** A value is read only at or above this score. */
  threshold: number;
  /** A property is read only this far clear of the runner-up: the four are exclusive. */
  margin: number;
  property: readonly string[];
  need: readonly string[];
  defaults: { property: string; need: string };
  /** Axis B picks one value, the first in this order that is read: the page has one emphasis. */
  needOrder: readonly string[];
  /** A person's correction: its value names the axis value outright, and it overrides everything. */
  override: string;
  /** The share of cases held out as the comparison group, by the case id. */
  holdoutPercent: number;
  rules: readonly ContextRule[];
}

/**
 * The starting rules, to be tuned on the shadow data (design §3.3). Asking the price once is no
 * signal at all; reassurance is set only by the customer asking about vetting.
 */
export const CUSTOMER_CONTEXT_RULES: CustomerContextRules = {
  version: 1,
  threshold: 0.8,
  margin: 0.3,
  property: ['own_home', 'landlord', 'managing_agent', 'business_premises'],
  need: ['none', 'hands_off', 'list', 'urgent', 'price_focused', 'reassurance'],
  defaults: { property: 'own_home', need: 'none' },
  needOrder: ['urgent', 'list', 'hands_off', 'price_focused', 'reassurance'],
  override: 'staff_set',
  holdoutPercent: 20,
  rules: [
    { kind: 'says_lets_property', axis: 'property', value: 'landlord', weight: 1 },
    { kind: 'says_manages_for_others', axis: 'property', value: 'managing_agent', weight: 1 },
    { kind: 'says_business_premises', axis: 'property', value: 'business_premises', weight: 1 },
    { kind: 'says_own_home', axis: 'property', value: 'own_home', weight: 1 },
    { kind: 'says_tenant_will_give_access', axis: 'property', value: 'landlord', weight: 0.6 },
    { kind: 'says_tenant_will_give_access', axis: 'property', value: 'managing_agent', weight: 0.6 },
    // A company name or email supports an agent and a business alike, so they start below the
    // design's 0.4 and 0.5: at those, a stated agent with both scored 0.985 against the business's
    // 0.7 and missed the margin, which no rule meant.
    { kind: 'company_email_domain', axis: 'property', value: 'managing_agent', weight: 0.3 },
    { kind: 'company_email_domain', axis: 'property', value: 'business_premises', weight: 0.3 },
    { kind: 'company_name_given', axis: 'property', value: 'managing_agent', weight: 0.4 },
    { kind: 'company_name_given', axis: 'property', value: 'business_premises', weight: 0.4 },
    { kind: 'jobs_listed', axis: 'need', value: 'list', weight: 0.9, between: [3, Infinity] },
    { kind: 'jobs_listed', axis: 'need', value: 'list', weight: 0.5, between: [2, 2] },
    { kind: 'timeframe_urgent', axis: 'need', value: 'urgent', weight: 0.9 },
    { kind: 'says_needs_soon', axis: 'need', value: 'urgent', weight: 0.9 },
    { kind: 'says_wont_be_there', axis: 'need', value: 'hands_off', weight: 0.8 },
    { kind: 'says_comparing_quotes', axis: 'need', value: 'price_focused', weight: 0.9 },
    { kind: 'asks_best_price', axis: 'need', value: 'price_focused', weight: 0.6 },
    { kind: 'router_price_negotiation', axis: 'need', value: 'price_focused', weight: 0.6 },
    { kind: 'asks_about_vetting', axis: 'need', value: 'reassurance', weight: 1 },
  ],
};

export type ContextBand = 'low' | 'medium' | 'high';

export interface AxisReading {
  value: string;
  /** The score of the value read; for a default read for want of evidence, the default's own score. */
  confidence: number;
  /** The value was read from evidence, not fallen back to. */
  decided: boolean;
}

export interface CustomerContextReading {
  property: AxisReading;
  need: AxisReading;
  presented: 'tailored' | 'default';
  arm: 'tailored' | 'holdout';
  rulesVersion: number;
  /** The evidence that supported the values read. */
  signalIds: string[];
}

export interface ReadOptions {
  /** The case id: it fixes the arm, so a customer never moves between arms. */
  caseId: string;
  /** The customer objected to profiling (UK GDPR art. 21): the default page for good. */
  objected?: boolean;
  /** Tailored presentation is switched on. Off in the shadow version: every case is shown the default. */
  live?: boolean;
}

/** The band an axis's confidence falls in, as the event and Ben's badge show it. */
export function contextBand(confidence: number): ContextBand {
  return confidence >= 0.8 ? 'high' : confidence >= 0.5 ? 'medium' : 'low';
}

/** The case's arm, fixed by its id (FNV-1a), so it needs no assignment and never flips. */
export function contextArm(caseId: string, holdoutPercent: number): 'tailored' | 'holdout' {
  let hash = 0x811c9dc5;
  for (let i = 0; i < caseId.length; i++) {
    hash ^= caseId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % 100 < holdoutPercent ? 'holdout' : 'tailored';
}

const counts = (rule: ContextRule, value: ContextEvidence['value']): boolean => {
  if (rule.between) return typeof value === 'number' && value >= rule.between[0] && value <= rule.between[1];
  return value === true;
};

/**
 * Read the evidence. Each value's score is 1 − Π(1 − weight × confidence) over the signals that
 * support it, so weak signals add up and one strong one is enough. A property is read at or above
 * the threshold and the margin clear of the runner-up; a need, the first in `needOrder` at or above
 * the threshold. Otherwise the axis reads its default. A person's correction overrides both.
 */
export function readCustomerContext(
  evidence: readonly ContextEvidence[],
  rules: CustomerContextRules,
  options: ReadOptions,
): CustomerContextReading {
  const scores = new Map<string, { score: number; ids: string[] }>();
  for (const signal of evidence) {
    const confidence = Math.min(1, Math.max(0, signal.confidence));
    for (const rule of rules.rules) {
      if (rule.kind !== signal.kind || !counts(rule, signal.value)) continue;
      const key = `${rule.axis}:${rule.value}`;
      const now = scores.get(key) ?? { score: 0, ids: [] };
      now.score = 1 - (1 - now.score) * (1 - Math.min(1, rule.weight * confidence));
      now.ids.push(signal.id);
      scores.set(key, now);
    }
  }
  const scoreOf = (axis: string, value: string) => scores.get(`${axis}:${value}`)?.score ?? 0;
  const idsOf = (axis: string, value: string) => scores.get(`${axis}:${value}`)?.ids ?? [];

  const ranked = [...rules.property]
    .map((value) => ({ value, score: scoreOf('property', value) }))
    .sort((a, b) => b.score - a.score);
  const [best, runnerUp] = ranked;
  let property: AxisReading =
    best && best.score >= rules.threshold && best.score - (runnerUp?.score ?? 0) >= rules.margin
      ? { value: best.value, confidence: best.score, decided: true }
      : {
          value: rules.defaults.property,
          confidence: scoreOf('property', rules.defaults.property),
          decided: false,
        };
  const needValue = rules.needOrder.find((value) => scoreOf('need', value) >= rules.threshold);
  let need: AxisReading = needValue
    ? { value: needValue, confidence: scoreOf('need', needValue), decided: true }
    : { value: rules.defaults.need, confidence: 0, decided: false };
  const signalIds = [...idsOf('property', property.value), ...idsOf('need', need.value)];

  // A person's correction is the last word on its axis.
  for (const signal of evidence) {
    if (signal.kind !== rules.override || typeof signal.value !== 'string') continue;
    if (rules.property.includes(signal.value))
      property = { value: signal.value, confidence: 1, decided: true };
    else if (rules.need.includes(signal.value)) need = { value: signal.value, confidence: 1, decided: true };
    else continue;
    signalIds.push(signal.id);
  }

  const arm = contextArm(options.caseId, rules.holdoutPercent);
  const tailorable =
    (property.decided && property.value !== rules.defaults.property) ||
    (need.decided && need.value !== rules.defaults.need);
  return {
    property,
    need,
    presented: options.live && arm === 'tailored' && !options.objected && tailorable ? 'tailored' : 'default',
    arm,
    rulesVersion: rules.version,
    signalIds: [...new Set(signalIds)],
  };
}

/**
 * Words that would say something about the person rather than the job: age, living alone, family,
 * health or disability, pregnancy, religion, ethnicity or nationality, sexuality, marital status.
 * A quote that carries one is never kept as evidence (design §6.2): the closed kinds cannot hold
 * such a detail, and this keeps one from riding in on the words quoted for an allowed kind.
 */
const RE_PROTECTED_DETAIL = new RegExp(
  [
    // age
    String.raw`\b\d{2,3}\s*(?:years?(?:\s+old)?|yrs?|y\/?o)\b`,
    String.raw`\b(?:aged?|in (?:her|his|their) (?:\d0s|eighties|nineties|seventies|sixties))\b`,
    String.raw`\b(?:she|he|they|mum|dad|mother|father)(?:['’]s| is| are)\s+\d{2,3}\b`,
    String.raw`\b(?:elderly|pensioners?|pensions?|retired|retirement|oap|seniors?|frail|vulnerable)\b`,
    String.raw`\bold(?:er)? (?:lady|man|woman|gentleman|gent|person|people|couple)\b`,
    // living alone, family and marital status
    String.raw`\b(?:lives?|living) (?:alone|on (?:her|his|their|my) own|by (?:her|him|them|my)sel(?:f|ves))\b`,
    String.raw`\bon (?:her|his) own\b`,
    String.raw`\b(?:mum|mums|mom|mother|dad|father|parents?|gran|granny|grandma|grandad|grandpa|grandmother|grandfather|nan|nana|husband|wife|son|daughter|kids?|children|child|baby|sister|brother|aunt|uncle|niece|nephew|widow|widowed|widower|divorced|separated|bereaved|passed away|carer)(?:['’]s)?\b`,
    String.raw`\bmy partner\b`,
    // health and disability
    String.raw`\b(?:disabled|disability|wheelchair|mobility|illness|ill|sick|poorly|hospital|surgery|cancer|dementia|alzheimer['’]?s?|blind|deaf|medication|pregnant|pregnancy|mental health|depressed|depression|anxiety|autism|autistic|adhd|diabetic|diabetes|stroke|arthritis|hip replacement)\b`,
    // religion, ethnicity, nationality, sexuality, gender
    String.raw`\b(?:muslim|christian|jewish|hindu|sikh|buddhist|religion|religious|church|mosque|synagogue|temple|ethnic|ethnicity|nationality|immigrant|asylum|gay|lesbian|bisexual|trans|transgender|non-binary)\b`,
  ].join('|'),
  'i',
);

/** The first word in `text` that would say something protected about a person, or null. */
export function protectedDetailIn(text: string): string | null {
  return RE_PROTECTED_DETAIL.exec(text)?.[0] ?? null;
}
