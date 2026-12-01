// Intent: ruling 288 (docs/rulings.md). Ben's Today screen has its own dark and light colours, and
// both meet WCAG 2.2 AA: 4.5:1 for text, 3:1 for the edge of a control and for a meaningful drawing.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const { desk } = JSON.parse(readFileSync(path.join(here, 'tokens.json'), 'utf8')) as {
  desk: {
    color: { name: string; dark: string; light: string }[];
    fixed: { name: string; value: string }[];
  };
};
const css = readFileSync(path.join(here, 'tokens.css'), 'utf8');

/** The custom properties one rule declares, as the stylesheet the screen loads has them. */
function declared(selector: string): Map<string, string> {
  const start = css.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`tokens.css has no ${selector} rule`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return new Map(
    [...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((match) => [
      match[1]!,
      match[2]!.replace(/\s+/g, ' ').trim(),
    ]),
  );
}

const base = declared('.hs-bens-desk');
const themes = {
  dark: base,
  // The light rule only overrides, so a name it leaves out keeps the dark value on screen.
  light: new Map([...base, ...declared(".hs-bens-desk[data-theme='light']")]),
};

type Rgb = [number, number, number];

function parse(value: string): { rgb: Rgb; alpha: number } {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex)
    return {
      rgb: [0, 2, 4].map((at) => Number.parseInt(hex[1]!.slice(at, at + 2), 16)) as Rgb,
      alpha: 1,
    };
  const rgba = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(value);
  if (!rgba) throw new Error(`not a colour: ${value}`);
  return { rgb: [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])], alpha: Number(rgba[4]) };
}

function over(top: string, under: Rgb): Rgb {
  const { rgb, alpha } = parse(top);
  return rgb.map((channel, at) => channel * alpha + under[at]! * (1 - alpha)) as Rgb;
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

const GROUNDS = ['bg-0', 'bg-1', 'bg-2', 'bg-3'];

describe.each(['dark', 'light'] as const)("Ben's desk in %s", (theme) => {
  const value = (name: string) => {
    const found = themes[theme].get(`desk-${name}`);
    if (!found) throw new Error(`no --desk-${name}`);
    return found;
  };
  const solid = (name: string) => parse(value(name)).rgb;

  /** Every pairing below the wanted ratio, so a failure names the colours to change. */
  const short = (wanted: number, pairs: [string, Rgb, string, Rgb][]) =>
    pairs
      .map(([front, frontRgb, back, backRgb]) => ({ front, back, ratio: contrast(frontRgb, backRgb) }))
      .filter((pair) => pair.ratio < wanted);

  it('is what tokens.json says it is', () => {
    for (const token of desk.color)
      expect([token.name, themes[theme].get(token.name)]).toEqual([token.name, token[theme]]);
    for (const token of desk.fixed)
      expect([token.name, themes[theme].get(token.name)]).toEqual([token.name, token.value]);
    const known = [...desk.color, ...desk.fixed].map((token) => token.name).sort();
    expect([...themes[theme].keys()].sort()).toEqual(known);
  });

  it('keeps text at 4.5 to 1 on every ground', () => {
    const pairs: [string, Rgb, string, Rgb][] = [];
    for (const ink of ['fg-1', 'fg-2', 'fg-3', 'accent-text', 'warn', 'danger'])
      for (const ground of GROUNDS) pairs.push([ink, solid(ink), ground, solid(ground)]);
    expect(short(4.5, pairs)).toEqual([]);
  });

  it('keeps text at 4.5 to 1 on a tinted ground and on the main button', () => {
    const pairs: [string, Rgb, string, Rgb][] = [];
    // Tints sit on the ground or on a card, never on the hover ground, and never carry dim text.
    for (const [tint, own] of [
      ['accent-dim', 'accent-text'],
      ['warn-dim', 'warn'],
      ['danger-dim', 'danger'],
    ] as const)
      for (const ground of ['bg-0', 'bg-2'])
        for (const ink of [own, 'fg-1', 'fg-2'])
          pairs.push([ink, solid(ink), `${tint} on ${ground}`, over(value(tint), solid(ground))]);
    for (const fill of ['accent', 'accent-strong'])
      pairs.push(['on-accent', solid('on-accent'), fill, solid(fill)]);
    expect(short(4.5, pairs)).toEqual([]);
  });

  it('keeps control edges and drawings at 3 to 1 on every ground', () => {
    const pairs: [string, Rgb, string, Rgb][] = [];
    for (const mark of ['edge', 'idle', 'accent', 'warn', 'danger'])
      for (const ground of GROUNDS) pairs.push([mark, solid(mark), ground, solid(ground)]);
    expect(short(3, pairs)).toEqual([]);
  });
});
