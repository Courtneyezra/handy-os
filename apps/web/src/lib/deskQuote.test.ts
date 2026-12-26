/**
 * Handy's answer to an ask is laid under what Ben has typed since: skills filed to the words it read
 * do not carry onto words or a category he has changed meanwhile.
 */
import type { ManualQuoteDraft, ManualQuoteJob } from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { withHandyAnswer, type QuoteDraft } from './deskQuote';

const job = (more: Partial<ManualQuoteJob> = {}): ManualQuoteJob => ({
  lineKey: 'a',
  title: 'Replace a ceiling light fitting',
  category: 'electrical_minor',
  minutes: 60,
  materials: [],
  steps: [],
  assumptions: [],
  notIncluded: [],
  ...more,
});
const handys = job({ subcategories: ['light_fittings'] });
const answer = { jobs: [handys], notes: [], partNames: {} } as unknown as ManualQuoteDraft;
const draft = (typed: ManualQuoteJob): QuoteDraft => ({
  base: null,
  jobs: [typed],
  emergency: false,
  partNames: {},
  asks: [
    {
      id: 'ask',
      kind: 'job',
      lineKey: 'a',
      words: 'light',
      listed: [],
      placeholder: job(),
    },
  ],
});

describe('withHandyAnswer', () => {
  it('keeps the skills Handy filed to untouched work', () => {
    expect(withHandyAnswer(draft(job()), 'ask', answer).jobs[0]!.subcategories).toEqual(['light_fittings']);
  });

  it('drops them from work whose words Ben has changed since he asked', () => {
    const changed = job({ title: 'Replace a double socket' });
    const merged = withHandyAnswer(draft(changed), 'ask', answer).jobs[0]!;
    expect(merged.title).toBe('Replace a double socket');
    expect(merged.subcategories).toBeUndefined();
  });
  it('keeps the kind of work a skill Ben ticked meanwhile belongs to, when Handy files the work elsewhere', () => {
    const asked = job({ title: 'Reduce the beech crown', category: 'garden_maintenance' });
    const ticked = { ...asked, subcategories: ['hedges_shrubs' as const] };
    const base = draft(ticked);
    const late = {
      ...base,
      asks: [{ ...base.asks![0]!, placeholder: asked }],
    } as QuoteDraft;
    const filed = {
      jobs: [job({ title: asked.title, category: 'carpentry', extraMinutes: 45, unitCount: 2 })],
      notes: [],
      partNames: {},
    };
    const merged = withHandyAnswer(late, 'ask', filed as unknown as ManualQuoteDraft).jobs[0]!;
    expect(merged.category).toBe('garden_maintenance');
    expect(merged.subcategories).toEqual(['hedges_shrubs']);
    expect(merged).not.toHaveProperty('extraMinutes');
    expect(merged).not.toHaveProperty('unitCount');
  });
});
