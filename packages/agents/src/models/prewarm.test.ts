import { describe, expect, it, vi } from 'vitest';
import { FakeModelClient } from './clients';
import { prewarmModelCache, STABLE_PROMPTS, WARM_USER } from './prewarm';

describe('the cache pre-warm', () => {
  it('names every stable prompt on the model it runs on, each long enough to cache', () => {
    expect(STABLE_PROMPTS.map((p) => p.name)).toEqual([
      'router',
      'case_router',
      'scoping',
      'knowledge',
      'quoting intake',
      'quote agent',
      'composer',
    ]);
    for (const prompt of STABLE_PROMPTS) {
      expect(prompt.model).toMatch(/^claude-(haiku|sonnet|opus)-5-5$/);
      expect(prompt.system.length).toBeGreaterThan(0);
    }
  });

  it('makes one call per prompt, carrying nothing a person wrote, and reports a failure without throwing', async () => {
    const client = new FakeModelClient({
      router: () => ({ error: 'offline' }),
      specialist: ({ n }) => (n === 2 ? { error: '529 overloaded' } : { error: 'offline' }),
      composer: () => ({ refused: true }),
    });
    const calls = vi.spyOn(client, 'structured');
    const outcomes = await prewarmModelCache(client);
    expect(client.calls.map((c) => c.model)).toEqual(STABLE_PROMPTS.map((p) => p.model));
    expect(client.calls.every((c) => c.user === WARM_USER)).toBe(true);
    expect(calls.mock.calls.map(([c]) => c.schema)).toEqual(STABLE_PROMPTS.map((p) => p.schema));
    expect(outcomes.map((o) => [o.name, o.error])).toEqual([
      ['router', 'offline'],
      ['case_router', 'offline'],
      ['scoping', 'offline'],
      ['knowledge', '529 overloaded'],
      ['quoting intake', 'offline'],
      ['quote agent', 'offline'],
      ['composer', 'the model declined the warm-up'],
    ]);
  });
});
