// Intent: the design foundation (the screen rebuild's piece 0): DESIGN.md is written from
// tokens.json, in Stitch's format with a staff look from the desk and one customer look, and the two
// cannot drift.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { designMd } from './design-md';
import source from './tokens.json' with { type: 'json' };

const committed = readFileSync(new URL('../../../DESIGN.md', import.meta.url), 'utf8');
const front = parse(committed.split('---\n')[1]!) as {
  colors: {
    staff: Record<'dark' | 'light', Record<string, string>>;
    customer: Record<string, string>;
  };
};

describe('DESIGN.md', () => {
  it('is what `pnpm design:md` writes from the tokens as they are', () => {
    expect(committed).toBe(designMd());
  });

  it('carries every desk colour in the staff look and tokens.json values in the customer look', () => {
    for (const mode of ['dark', 'light'] as const)
      expect(front.colors.staff[mode]).toEqual(
        Object.fromEntries(
          source.desk.color
            .filter((token) => token.name !== 'desk-shadow')
            .map((token) => [token.name.replace('desk-', ''), token[mode]]),
        ),
      );
    const values = new Map(source.color.tokens.map((token) => [token.name, token.value]));
    const customer = Object.entries(front.colors.customer);
    expect(customer.length).toBeGreaterThan(0);
    for (const [name, value] of customer) expect([name, value]).toEqual([name, values.get(name)]);
  });
});
