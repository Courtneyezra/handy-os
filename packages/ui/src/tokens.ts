/**
 * Typed design tokens. The values are `tokens.json` (and the CSS variables in `tokens.css`).
 * A test fails if this module and the JSON disagree.
 */
import source from './tokens.json' with { type: 'json' };

export const tokenSource = source;

type NamedValue = { readonly name: string; readonly value: string };

function byName<T extends NamedValue>(tokens: readonly T[]): { [K in T['name']]: string } {
  return Object.fromEntries(tokens.map((token) => [token.name, token.value])) as {
    [K in T['name']]: string;
  };
}

/** Colour, named as the CSS variables are (`navy`, `slate-900`, `amber-400`). */
export const color = byName(source.color.tokens);

export const space = byName(source.spacing.tokens);
export const radius = byName(source.radius.tokens);
export const layout = byName(source.layout.tokens);

export const fontFamily = source.type.families.sans;

export interface TypeStyle {
  fontSize: string;
  lineHeight: number;
  fontWeight: number;
  letterSpacing?: string;
}

/** Type styles for the phone, keyed by the style name (`body`, `big`, `amount`). */
export const typeStyle: Record<string, TypeStyle> = Object.fromEntries(
  source.type.groups.flatMap((group) =>
    group.styles.map((style) => [
      style.name,
      {
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        fontWeight: style.fontWeight,
        ...('letterSpacing' in style && style.letterSpacing ? { letterSpacing: style.letterSpacing } : {}),
      },
    ]),
  ),
);

export const typeNames = source.type.groups.flatMap((group) => group.styles.map((style) => style.name));
