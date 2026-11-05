import { describe, expect, it } from 'vitest';
import { assignVariant, stableBucket } from './variation';

const VARIANTS = ['dark', 'light'] as const;

describe('assigning a variant', () => {
  it('gives the baseline to everyone while the test is not running', () => {
    for (let i = 0; i < 200; i++)
      expect(assignVariant(`link-${i}`, 'barTheme', VARIANTS, false)).toBe('dark');
  });

  it('gives a key the same variant every time', () => {
    for (let i = 0; i < 200; i++) {
      const first = assignVariant(`link-${i}`, 'barTheme', VARIANTS, true);
      expect(assignVariant(`link-${i}`, 'barTheme', VARIANTS, true)).toBe(first);
    }
  });

  it('splits keys close to evenly', () => {
    let light = 0;
    for (let i = 0; i < 4000; i++)
      if (assignVariant(`link-${i}`, 'barTheme', VARIANTS, true) === 'light') light++;
    expect(light).toBeGreaterThan(1800);
    expect(light).toBeLessThan(2200);
  });

  it('splits two tests independently of each other', () => {
    let both = 0;
    for (let i = 0; i < 4000; i++)
      if (
        assignVariant(`link-${i}`, 'barTheme', VARIANTS, true) === 'light' &&
        assignVariant(`link-${i}`, 'giftCard', ['shown', 'hidden'] as const, true) === 'hidden'
      )
        both++;
    expect(both).toBeGreaterThan(800);
    expect(both).toBeLessThan(1200);
  });

  it('refuses a split over no buckets', () => {
    expect(() => stableBucket('link', 0)).toThrow(RangeError);
  });
});
