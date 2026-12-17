/** Red, green and blue 0 to 255, alpha 0 to 1. */
export type Rgba = readonly [number, number, number, number];

/** WCAG 2.2 AA for text. */
export const MINIMUM = 4.5;

/** Paint `layers` over white, the first one lowest, and give the opaque colour a reader sees. */
export function composite(layers: readonly Rgba[]): Rgba {
  let [r, g, b] = [255, 255, 255];
  for (const [red, green, blue, alpha] of layers) {
    r = red * alpha + r * (1 - alpha);
    g = green * alpha + g * (1 - alpha);
    b = blue * alpha + b * (1 - alpha);
  }
  return [r, g, b, 1];
}

function luminance([r, g, b]: Rgba): number {
  const [red, green, blue] = [r, g, b].map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

/** The contrast of text over its backgrounds (lowest first), as WCAG measures it. */
export function textContrast(text: Rgba, backgrounds: readonly Rgba[]): number {
  const behind = composite(backgrounds);
  const [one, two] = [luminance(composite([behind, text])), luminance(behind)];
  return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
}

export const hex = (colour: Rgba): string =>
  `#${colour
    .slice(0, 3)
    .map((channel) => Math.round(channel).toString(16).padStart(2, '0'))
    .join('')}`;
