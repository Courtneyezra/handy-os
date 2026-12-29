/**
 * A realistic page draft for tests of the growth drafts and page records: a plumbing page of well over
 * the thin-content bar of its own words, written the way the Handy agent is told to write one. The
 * names are invented. For tests only: the package's testing subpath, never its index.
 */
import type { GrowthDraftInput } from './growth-drafts';

const SECTIONS = [
  {
    heading: 'What a plumbing visit covers',
    body: 'Most plumbing calls are small and annoying rather than dramatic: a tap that drips through the night, a toilet that keeps refilling, a sink that drains slowly, or a pipe joint that weeps when the heating comes on. A vetted handyman who holds the plumbing trade looks at the fault first, tells you what is wrong in plain words, and agrees the work with you before touching anything. Where a part is needed we bring the usual ones in the van, so most repairs are finished on the first visit.',
  },
  {
    heading: 'How we price the work',
    body: 'You send a photo or a short video of the fault and the details of the home. We come back with one fixed price for the job, written down, so the amount you agree is the amount you pay. There is no call-out charge and no meter running while someone works. If we find something unexpected behind a panel, we stop, show you, and agree any extra work with you before it starts.',
  },
  {
    heading: 'Why local matters',
    body: 'Homes in the area have their own habits: older terraces with tired stopcocks, newer flats with tight access under the sink, and houses that have been altered more than once. The people who visit know the streets, arrive in the window they gave you, and message before they set off. When the job is done we send photos of the finished work and leave the space as tidy as we found it.',
  },
  {
    heading: 'Small jobs are welcome',
    body: 'Nobody should feel embarrassed to ask for a small repair. Changing a tap washer, resealing around a basin, fitting a new shower head, replacing a worn flush valve or freeing a stiff isolation valve are all ordinary visits, and they often prevent the larger problems that follow a slow leak. If several small jobs are waiting, tell us and we can usually deal with them on the same visit.',
  },
];

export const pageFaq = [
  {
    q: 'Do you bring the parts for a plumbing repair?',
    a: 'We carry the common washers, seals, valves and fittings, so most repairs are finished on the first visit. If something unusual is needed, we tell you what it is and when it will arrive before we book the second visit.',
  },
  {
    q: 'Can you fix a leak that is getting worse?',
    a: 'Yes. Tell us how bad it is when you ask for the price, and mention whether you can reach the stopcock. We will give you advice to limit the damage while you wait for the visit.',
  },
  {
    q: 'Who does the work in my home?',
    a: 'A vetted handyman from {brand}, who holds the plumbing trade. The work is covered by {guarantee}, and we carry {insuredAmount} of public liability insurance.',
  },
];

export const pageBenefits = [
  'A fixed price agreed before any work starts',
  'Common parts carried, so most repairs are finished first time',
  'Photos of the finished work and a tidy finish',
  'Covered by {guarantee}',
];

/** A trade-in-a-suburb or trade-in-a-city page of about 400 words of its own. */
export function longPageDraft(
  suburb: string | null = 'Beeston',
  patch: Record<string, unknown> = {},
): GrowthDraftInput {
  const place = suburb ?? 'Nottingham';
  return {
    kind: 'page',
    fields: {
      pageKind: suburb === null ? 'trade_city' : 'trade_suburb',
      trade: 'plumbing',
      city: 'Nottingham',
      suburb,
      title: `Plumbing repairs in ${place}`,
      metaDescription: `Plumbing repairs in ${place} by a vetted local handyman, with {insuredAmount} cover.`,
      intro: `We repair taps, pipes, toilets and sinks in ${place} homes. A vetted local handyman looks at the fault, agrees one fixed price with you, and puts it right.`,
      benefits: pageBenefits,
      sections: SECTIONS,
      faq: pageFaq,
      ...patch,
    },
  } as GrowthDraftInput;
}
