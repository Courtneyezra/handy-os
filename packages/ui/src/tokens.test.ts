import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { color, fontFamily, layout, radius, space, typeNames, typeStyle } from './tokens';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = JSON.parse(readFileSync(path.join(here, 'tokens.json'), 'utf8')) as {
  color: { tokens: { name: string; value: string }[] };
  spacing: { tokens: { name: string; value: string }[] };
  radius: { tokens: { name: string; value: string }[] };
  layout: { tokens: { name: string; value: string }[] };
  type: { families: { sans: string }; groups: { styles: { name: string; fontSize: string }[] }[] };
};

describe('design tokens', () => {
  it('matches tokens.json for colour, space, radius and layout', () => {
    for (const token of source.color.tokens)
      expect(color[token.name as keyof typeof color]).toBe(token.value);
    for (const token of source.spacing.tokens)
      expect(space[token.name as keyof typeof space]).toBe(token.value);
    for (const token of source.radius.tokens)
      expect(radius[token.name as keyof typeof radius]).toBe(token.value);
    for (const token of source.layout.tokens)
      expect(layout[token.name as keyof typeof layout]).toBe(token.value);
    expect(color.navy).toBe('#1B2A4A');
    expect(color.amber).toBe('#F5A623');
    expect(layout['touch-target']).toBe('44px');
  });

  it('names Poppins and every type style', () => {
    expect(fontFamily).toBe(source.type.families.sans);
    const names = source.type.groups.flatMap((group) => group.styles.map((style) => style.name));
    expect(typeNames).toEqual(names);
    expect(typeStyle.body?.fontSize).toBe('13px');
    expect(typeStyle.amount?.fontWeight).toBe(800);
  });
});
