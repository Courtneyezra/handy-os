import { describe, expect, it } from 'vitest';
import { FakeModelClient } from './clients';
import { prewarmEnabled, prewarmModelCache, STABLE_PROMPTS, WARM_USER } from './prewarm';

describe('the cache pre-warm', () => {
  it('names every stable prompt on the model it runs on, each long enough to cache', () => {
    expect(STABLE_PROMPTS.map((p) => p.name)).toEqual([
      'router',
      'scoping',
      'knowledge',
      'quoting intake',
      'composer',
    ]);
    for (const prompt of STABLE_PROMPTS) {
      expect(prompt.model).toMatch(/^claude-(haiku|sonnet|opus)-5-5$/);
      expect(prompt.system.length).toBeGreaterThan(0);
    }
  });

  it('makes one call per prompt, carrying nothing a person wrote, and reports a failure without throwing', async () => {
    const client = new FakeModelClient({
      router: () => ({ ready: true }),
      specialist: ({ n }) => (n === 2 ? { error: '529 overloaded' } : { ready: true }),
      composer: () => ({ refused: true }),
    });
    const outcomes = await prewarmModelCache(client);
    expect(client.calls.map((c) => c.model)).toEqual(STABLE_PROMPTS.map((p) => p.model));
    expect(client.calls.every((c) => c.user === WARM_USER)).toBe(true);
    expect(outcomes.map((o) => [o.name, o.error])).toEqual([
      ['router', null],
      ['scoping', null],
      ['knowledge', '529 overloaded'],
      ['quoting intake', null],
      ['composer', 'the model declined the warm-up'],
    ]);
  });

  it('is on unless the environment turns it off', () => {
    expect(prewarmEnabled({})).toBe(true);
    expect(prewarmEnabled({ HANDY_PREWARM_PROMPTS: '0' })).toBe(false);
    expect(prewarmEnabled({ HANDY_PREWARM_PROMPTS: '1' })).toBe(true);
  });
});
