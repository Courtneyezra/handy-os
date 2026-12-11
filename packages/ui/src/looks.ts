/**
 * The two looks the rebuild draws from: which of the tokens each one uses. DESIGN.md is written from
 * this (`design-md.ts`) and `/gallery` shows it, so the document and the component sheet agree.
 * Screens still draw in today's styles until their own round moves them.
 */
import source from './tokens.json' with { type: 'json' };

/** Staff: Ben, the handymen and the founder. It is the desk's Today screen (ruling 288). */
export const staffLook = {
  font: source.desk.fixed.find((token) => token.name === 'desk-font-sans')!.value,
  mono: source.desk.fixed.find((token) => token.name === 'desk-font-mono')!.value,
  colors: source.desk.color
    .filter((token) => token.name !== 'desk-shadow')
    .map((token) => ({ ...token, name: token.name.slice('desk-'.length) })),
  radii: source.desk.fixed
    .filter((token) => token.name.startsWith('desk-radius-'))
    .map((token) => ({ ...token, name: token.name.slice('desk-radius-'.length) })),
  type: source.desk.type,
} as const;

/** The two sets of colours the customer's pages are drawn in today; the customer look is one of them. */
const CUSTOMER_PALETTES = {
  quote: [
    'slate-900',
    'navy',
    'white',
    'page-customer',
    'slate-600',
    'slate-500',
    'slate-300',
    'slate-200',
    'slate-100',
    'quote-green',
    'quote-green-light',
    'quote-green-pale',
    'quote-green-deep',
    'quote-yellow',
    'quote-yellow-deep',
    'slot-line',
    'good',
    'bad',
  ],
  brand: [
    'navy',
    'amber',
    'cream',
    'page-customer',
    'white',
    'slate-900',
    'slate-600',
    'slate-500',
    'slate-200',
    'slate-100',
    'slot-line',
    'good',
    'bad',
  ],
} as const;

const customerPalette: keyof typeof CUSTOMER_PALETTES = 'quote';

const BUTTONS = {
  quote: { background: 'quote-yellow', text: 'navy' },
  brand: { background: 'amber', text: 'navy' },
} as const;

export const customerLook = {
  palette: customerPalette as keyof typeof CUSTOMER_PALETTES,
  font: source.type.families.sans,
  colors: CUSTOMER_PALETTES[customerPalette].map((name) => {
    const token = source.color.tokens.find((candidate) => candidate.name === name);
    if (!token) throw new Error(`tokens.json has no colour ${name}`);
    return token;
  }),
  button: BUTTONS[customerPalette],
  radii: source.radius.tokens.map((token) => ({ ...token, name: token.name.slice('radius-'.length) })),
  type: source.type.groups.flatMap((group) => group.styles),
} as const;

export const spacing = source.spacing.tokens.map((token) => ({
  ...token,
  name: token.name.slice('space-'.length),
}));
