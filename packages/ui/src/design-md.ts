/**
 * Writes DESIGN.md, in Google Stitch's open format (github.com/google-labs-code/design.md): the
 * values come from `tokens.json` through `looks.ts`, the words are written here. Run
 * `pnpm design:md` after changing either; `design-md.test.ts` fails while the file is behind.
 */
import { customerLook, spacing, staffLook } from './looks';

const quoted = (value: string | number) =>
  typeof value === 'number' ? String(value) : JSON.stringify(value);

const block = (indent: number, entries: [string, string | number][]) =>
  entries.map(([key, value]) => `${' '.repeat(indent)}${key}: ${quoted(value)}`).join('\n');

const typeBlock = (
  family: string,
  styles: readonly {
    name: string;
    fontSize: string;
    lineHeight: number;
    fontWeight: number;
    letterSpacing?: string;
  }[],
) =>
  styles
    .map((style) => {
      const entries: [string, string | number][] = [
        ['fontFamily', family],
        ['fontSize', style.fontSize],
        ['fontWeight', style.fontWeight],
        ['lineHeight', style.lineHeight],
      ];
      if (style.letterSpacing) entries.push(['letterSpacing', style.letterSpacing]);
      return `    ${style.name}:\n${block(6, entries)}`;
    })
    .join('\n');

function frontMatter(): string {
  const mode = (name: 'dark' | 'light') =>
    block(
      6,
      staffLook.colors.map((token) => [token.name, token[name]]),
    );
  const button = (look: string, background: string, text: string, rounded: string) =>
    [
      `  button-primary-${look}:`,
      block(4, [
        ['backgroundColor', `{colors.${background}}`],
        ['textColor', `{colors.${text}}`],
        ['rounded', `{rounded.${rounded}}`],
        ['height', '44px'],
      ]),
    ].join('\n');
  return [
    '---',
    'version: alpha',
    'name: Handy OS',
    'description: Two looks for one product, a staff look and a customer look.',
    'colors:',
    '  staff:',
    '    dark:',
    mode('dark'),
    '    light:',
    mode('light'),
    '  customer:',
    block(
      4,
      customerLook.colors.map((token) => [token.name, token.value]),
    ),
    'typography:',
    '  staff:',
    typeBlock(staffLook.font, staffLook.type),
    '  customer:',
    typeBlock(customerLook.font, customerLook.type),
    'rounded:',
    '  staff:',
    block(
      4,
      staffLook.radii.map((token) => [token.name, token.value]),
    ),
    '  customer:',
    block(
      4,
      customerLook.radii.map((token) => [token.name, token.value]),
    ),
    'spacing:',
    block(
      2,
      spacing.map((token) => [token.name, token.value]),
    ),
    'components:',
    button('staff', 'staff.dark.accent', 'staff.dark.on-accent', 'staff.md'),
    button(
      'customer',
      `customer.${customerLook.button.background}`,
      `customer.${customerLook.button.text}`,
      'customer.pill',
    ),
    '---',
  ].join('\n');
}

const table = (head: string[], rows: string[][]) =>
  [head, head.map(() => '---'), ...rows]
    .map((row) => `| ${row.map((cell) => cell.replaceAll('|', '\\|')).join(' | ')} |`)
    .join('\n');

const CUSTOMER_WORDS = {
  quote:
    'Green and yellow on dark navy, as the quote page has them: a green mark for what is chosen, one yellow button that books, and white cards on a pale page.',
  brand:
    'Navy and amber, the Handy Services brand: a navy top bar, an amber price, cream notes and white cards on a pale page.',
};

export function designMd(): string {
  const body = `
# Handy OS design

Written by \`pnpm design:md\` from \`packages/ui/src/tokens.json\`. Do not edit by hand. Who each screen
serves and what it must never show is in \`PRODUCT.md\`; each surface's design rounds are logged in
\`docs/design-system/rounds/\`.

The two looks are what the surface-by-surface rebuild draws from. A screen keeps today's styles until
its own round moves it.

## Overview

### Staff look

For Ben, the handymen and the founder. It is the desk's Today screen: calm until something needs a
person, dense but unhurried, one card in front. Dark by default, with light on request.

### Customer look

For homeowners, landlords and tenants. ${CUSTOMER_WORDS[customerLook.palette]} It reads as a local
business, on a phone first.

## Colors

### Staff look

Ice cyan (\`accent\`) is calm: the main button, booked time, the focus ring. Ember (\`warn\`) is what needs
Ben. Red (\`danger\`) is a complaint or stuck work. Everything else is ground, line and ink.

${table(
  ['Token', 'Dark', 'Light', 'Use'],
  staffLook.colors.map((token) => [token.name, token.dark, token.light, token.usage]),
)}

### Customer look

${table(
  ['Token', 'Value', 'Use'],
  customerLook.colors.map((token) => [token.name, token.value, token.usage]),
)}

## Typography

### Staff look

Space Grotesk for words and JetBrains Mono for times, ages and amounts.

${table(
  ['Style', 'Size', 'Weight', 'Use'],
  staffLook.type.map((style) => [style.name, style.fontSize, String(style.fontWeight), style.usage]),
)}

### Customer look

Poppins throughout.

${table(
  ['Style', 'Size', 'Weight', 'Use'],
  customerLook.type.map((style) => [style.name, style.fontSize, String(style.fontWeight), style.usage]),
)}

## Layout

Phone first at 390px, and every screen also works at 1280px. A phone shows one column at a time
(ruling 98). Anything tappable is at least 44px. Customer pages and the handyman app centre one column
of at most 560px from 600px; the desk and founder views flow cards into columns from 900px. Space comes
from the four spacing tokens.

## Elevation & Depth

### Staff look

One card stands on the stage with \`desk-shadow\`; rows and panels are told apart by ground and line,
not by more shadows.

### Customer look

Flat: cards are told apart by a 1px edge on a pale page. A sheet that rises from the bottom is the one
layer above the page.

## Shapes

### Staff look

Small and square-shouldered: ${staffLook.radii.map((token) => `${token.value} ${token.usage.toLowerCase().replace(/\.$/, '')}`).join('; ')}.

### Customer look

Round: cards at 22px, buttons and chips as full pills, inset items at 14px.

## Motion

Motion answers a person's action and shows where something went; it never plays to decorate. One pass,
short, with ease-out. With \`prefers-reduced-motion\` every move is a cut. The one repeating mark is the
desk's live dot. Use the project's \`transitions-dev\` skill for the patterns.

## Voice & Content Strategy

Plain words, short sentences, one idea on a control. Labels name the outcome ("Book Thu 8 Oct · pay £61
deposit", "Accept job"). Say the consequence next to the choice. No emoji. A customer is written to as
"we", and nothing gives them a reason to know a model priced or wrote anything. The project's
\`no-ai-slop\` skill is the check for screen copy.

## Components

Build from the components in \`packages/ui\`; \`/gallery\` shows them in both looks on invented data. A
part a round is missing is written in plain code into \`packages/ui\`, not installed as a library.

- **Primary button.** One on a screen. Staff: \`accent\` with \`on-accent\` ink. Customer:
  \`${customerLook.button.background}\` with \`${customerLook.button.text}\` ink.
- **Card.** The unit of every screen: one thing, its facts, its actions.
- **Chip.** A state named in words as well as colour.

## Do's and Don'ts

- Do keep text at 4.5:1 or more and the edge of a control at 3:1 or more.
- Do name a state in words; colour alone says nothing.
- Do use invented people in every picture, and label a sample number as sample.
- Don't show a handyman what the customer pays, or a tenant any price.
- Don't show a customer a card or a label that says AI priced or wrote anything.
- Don't add a second primary button, a decorative animation or an icon set.
`;
  return `${frontMatter()}\n${body}`;
}
