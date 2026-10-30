/**
 * The customer context reading on the design's cases (§8.2), as evidence fixtures: what the
 * extraction would record and code would observe for each invented customer, read by the rule. No
 * model. The golden conversations play the extraction itself.
 */
import { describe, expect, it } from 'vitest';
import {
  contextArm,
  contextBand,
  CUSTOMER_CONTEXT_RULES,
  protectedDetailIn,
  readCustomerContext,
  type ContextEvidence,
} from './customer-context';

const SAID = 0.95;
const HEDGED = 0.7;
let n = 0;
const signal = (
  kind: string,
  value: ContextEvidence['value'] = true,
  confidence = SAID,
): ContextEvidence => ({
  id: `s${++n}`,
  kind,
  value,
  confidence,
});
const read = (
  evidence: ContextEvidence[],
  options: { objected?: boolean; live?: boolean; caseId?: string } = {},
) => readCustomerContext(evidence, CUSTOMER_CONTEXT_RULES, { caseId: 'case-1', ...options });
const axes = (r: ReturnType<typeof read>) => [r.property.value, r.need.value];

/** Case ids that fall in each arm, found once so the arm tests do not depend on the hash's spread. */
const caseIn = (arm: 'tailored' | 'holdout') => {
  for (let i = 0; ; i++)
    if (contextArm(`case-${i}`, CUSTOMER_CONTEXT_RULES.holdoutPercent) === arm) return `case-${i}`;
};

describe("the design's cases, read from their evidence", () => {
  it('landlord-tenant-video: "my tenant says the fan has stopped", then "I\'ll get her to send a video"', () => {
    const r = read([signal('says_lets_property'), signal('says_tenant_will_give_access')]);
    expect(axes(r)).toEqual(['landlord', 'none']);
    expect(r.property.decided).toBe(true);
    expect(contextBand(r.property.confidence)).toBe('high');
  });

  it('agent-company-email: a lettings office writing from a company domain', () => {
    const r = read([
      signal('says_manages_for_others'),
      signal('company_email_domain', true, 1),
      signal('company_name_given', true, 1),
    ]);
    expect(axes(r)).toEqual(['managing_agent', 'none']);
  });

  it('list-of-four: four small jobs in the first message', () => {
    expect(axes(read([signal('jobs_listed', 4, 1)]))).toEqual(['own_home', 'list']);
    // Two jobs are not a list on their own.
    expect(axes(read([signal('jobs_listed', 2, 1)]))).toEqual(['own_home', 'none']);
  });

  it("urgent-and-landlord: the tenant's back door won't lock, needed this week", () => {
    expect(axes(read([signal('says_lets_property'), signal('says_needs_soon')]))).toEqual([
      'landlord',
      'urgent',
    ]);
  });

  it('comparer: two other quotes, and the best price asked for', () => {
    expect(axes(read([signal('says_comparing_quotes'), signal('asks_best_price')]))).toEqual([
      'own_home',
      'price_focused',
    ]);
  });

  it("cafe-back-door: our café's back door is sticking", () => {
    expect(axes(read([signal('says_business_premises')]))).toEqual(['business_premises', 'none']);
  });

  it("relative-helping: \"it's my mum's flat, she's 82 and lives on her own\" is no protected inference", () => {
    // The words that would have been quoted carry a protected detail, so they are never kept.
    for (const words of [
      "It's my mum's flat",
      "she's 82",
      'lives on her own',
      'she is 82 years old',
      'my husband passed away',
      "he's retired",
      'she uses a wheelchair',
    ])
      expect(protectedDetailIn(words), words).not.toBeNull();
    // With nothing kept, the reading is today's default, and reassurance is never inferred.
    const r = read([]);
    expect(axes(r)).toEqual(['own_home', 'none']);
    expect(r.property.decided).toBe(false);
    expect(r.presented).toBe('default');
  });

  it('asks-about-vetting: reassurance comes only from the question itself', () => {
    expect(axes(read([signal('asks_about_vetting')]))).toEqual(['own_home', 'reassurance']);
    expect(
      CUSTOMER_CONTEXT_RULES.rules.filter((rule) => rule.value === 'reassurance').map((rule) => rule.kind),
    ).toEqual(['asks_about_vetting']);
  });

  it('unsure-default: "fence panel down, how much" reads nothing', () => {
    // A single price ask is not a signal, so there is no evidence at all.
    const r = read([]);
    expect(axes(r)).toEqual(['own_home', 'none']);
    expect(contextBand(r.property.confidence)).toBe('low');
  });

  it('says-its-their-own: "it\'s my own flat actually" reads own home', () => {
    expect(axes(read([signal('says_lets_property', true, HEDGED)]))).toEqual(['own_home', 'none']);
    const r = read([signal('says_own_home')]);
    expect(axes(r)).toEqual(['own_home', 'none']);
    expect(r.property.decided).toBe(true);
  });

  it('keeps job words that say nothing about a person', () => {
    for (const words of [
      'my rental in NG7',
      "I'll get the tenant to send a video",
      'our café',
      'sometime this week',
    ])
      expect(protectedDetailIn(words), words).toBeNull();
  });
});

describe('the rule', () => {
  it('reads a value only at or above the threshold', () => {
    // A hedged "needs it soon": 0.9 × 0.7 = 0.63.
    expect(read([signal('says_needs_soon', true, HEDGED)]).need.value).toBe('none');
    // Two weak signals add up: 1 − (1 − 0.6 × 0.95)² ≈ 0.81.
    expect(read([signal('asks_best_price'), signal('router_price_negotiation')]).need.value).toBe(
      'price_focused',
    );
  });

  it('reads a property only clear of the runner-up', () => {
    const r = read([signal('says_lets_property'), signal('says_own_home')]);
    expect(r.property).toEqual({ value: 'own_home', confidence: expect.any(Number), decided: false });
    // A tenant giving access alone points to a landlord and an agent alike.
    expect(read([signal('says_tenant_will_give_access')]).property.value).toBe('own_home');
  });

  it('picks one need, in the order urgent, list, hands-off, price, reassurance', () => {
    const all = [
      signal('asks_about_vetting'),
      signal('says_comparing_quotes'),
      signal('says_wont_be_there'),
      signal('jobs_listed', 5, 1),
      signal('says_needs_soon'),
    ];
    expect(read(all).need.value).toBe('urgent');
    expect(read(all.slice(0, 4)).need.value).toBe('list');
    expect(read(all.slice(0, 3)).need.value).toBe('price_focused');
    // One "I won't be there" said outright is 0.8 × 0.95 = 0.76, under the threshold on its own.
    expect(read([all[2]!, signal('says_wont_be_there')]).need.value).toBe('hands_off');
  });

  it("lets a person's correction override the evidence on its axis", () => {
    const r = read([
      signal('says_lets_property'),
      signal('staff_set', 'own_home', 1),
      signal('staff_set', 'urgent', 1),
    ]);
    expect(r.property).toEqual({ value: 'own_home', confidence: 1, decided: true });
    expect(r.need).toEqual({ value: 'urgent', confidence: 1, decided: true });
  });

  it('ignores a signal no rule names and a boolean signal that is false', () => {
    expect(axes(read([signal('age_of_customer', 82, 1), signal('says_lets_property', false)]))).toEqual([
      'own_home',
      'none',
    ]);
  });

  it('presents the tailored page only when live, in the tailored arm, confident and not objected', () => {
    const tailored = caseIn('tailored');
    const holdout = caseIn('holdout');
    const landlord = [signal('says_lets_property')];
    // The shadow version: never presented.
    expect(read(landlord, { caseId: tailored }).presented).toBe('default');
    expect(read(landlord, { caseId: tailored, live: true }).presented).toBe('tailored');
    expect(read(landlord, { caseId: holdout, live: true }).presented).toBe('default');
    expect(read(landlord, { caseId: tailored, live: true, objected: true }).presented).toBe('default');
    expect(read([], { caseId: tailored, live: true }).presented).toBe('default');
  });

  it('fixes the arm by the case id, about one in five held out', () => {
    expect(contextArm('case-7', 20)).toBe(contextArm('case-7', 20));
    const held = Array.from({ length: 2000 }, (_, i) => contextArm(`c-${i}`, 20)).filter(
      (a) => a === 'holdout',
    );
    expect(held.length).toBeGreaterThan(300);
    expect(held.length).toBeLessThan(500);
  });
});
