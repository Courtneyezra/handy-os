import { Check, X } from 'lucide-react';
import { useLanding } from './context';
import { GUARANTEE_SHORT } from './guarantee';
import type { Segment } from './segment-switcher';

const COMPARISONS: Record<Segment, { title: string; rows: [without: string, withUs: string][] }> = {
  home: {
    title: 'What you get with Handy',
    rows: [
      ['Left guessing', 'Photo updates as we go'],
      ['Unexpected extras', 'Extra work only with your approval'],
      ['No comeback if it fails', GUARANTEE_SHORT],
      ['2-3 week wait', 'Booked this week'],
      ['Mess left behind', "Spotless when we're done"],
    ],
  },
  rentals: {
    title: 'No chasing. No site visits. No invoice drama.',
    rows: [
      ['Chase 3 tradesmen, none confirm, tenant complains', '48-72hr commitment — one text, confirmed'],
      [
        'Drive to the property to check the work was done',
        'Photo report emailed on completion — job verified remotely',
      ],
      ['Play phone tag between tenant and tradesman', 'We coordinate directly with your tenant for access'],
      ['Chase for invoices weeks later, accounts frustrated', 'Invoice emailed same day — accounts-ready'],
    ],
  },
  business: {
    title: 'No closing the shop. No lost revenue. No mess.',
    rows: [
      ["Lose a day's trade", 'Work after-hours'],
      ['Customers see mess', 'Same-day, discreet'],
      ['Chase receipts', 'VAT invoice sorted'],
      ['Mess left behind', 'Spotless finish'],
    ],
  },
};

export function ComparisonSection({ segment }: { segment: Segment }) {
  const { brandName } = useLanding();
  const { title, rows } = COMPARISONS[segment];
  return (
    <section className="bg-white px-4 lg:px-8 py-16 lg:py-24">
      <div className="max-w-4xl mx-auto">
        <div className="text-center mb-10 lg:mb-14">
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-slate-900 mb-4">{title}</h2>
          <p className="text-slate-500 text-lg">What you avoid by choosing {brandName}</p>
        </div>

        <ComparisonLabels without="The usual handyman" withUs={`With ${brandName}`} />

        <div className="space-y-2 md:space-y-3">
          {rows.map(([without, withUs]) => (
            <div key={without} className="grid grid-cols-2 gap-2 md:gap-4 items-stretch">
              <ComparisonCell>{without}</ComparisonCell>
              <ComparisonCell good>{withUs}</ComparisonCell>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/** The two columns' names, over the cells. */
export function ComparisonLabels({ without, withUs }: { without: string; withUs: string }) {
  const label = 'text-center text-[10px] md:text-sm font-bold uppercase tracking-wider';
  return (
    <div className="grid grid-cols-2 gap-2 md:gap-4 mb-2 md:mb-3">
      <div className={`${label} text-slate-400`}>{without}</div>
      <div className={`${label} text-[#5f8209]`}>{withUs}</div>
    </div>
  );
}

/** One side of a comparison: grey with a cross, or green with a tick when `good`. */
export function ComparisonCell({
  good = false,
  className = '',
  children,
}: {
  good?: boolean;
  className?: string;
  children: string;
}) {
  const box = 'rounded-xl md:rounded-2xl px-2.5 py-2.5 md:px-6 md:py-5 flex items-center gap-1.5 md:gap-3.5';
  const mark = 'w-5 h-5 md:w-6 md:h-6 rounded-full flex items-center justify-center shrink-0';
  return good ? (
    <div
      className={`bg-gradient-to-br from-[#7DB00E] to-[#6a9a0c] shadow-lg shadow-[#7DB00E]/25 ${box} ${className}`}
    >
      <span className={`${mark} bg-white`}>
        <Check className="w-3 h-3 md:w-3.5 md:h-3.5 text-[#5f8209]" strokeWidth={3.5} />
      </span>
      <span className="text-white font-semibold text-[11px] md:text-base leading-snug">{children}</span>
    </div>
  ) : (
    <div className={`bg-slate-100 ${box} ${className}`}>
      <span className={`${mark} bg-slate-300/80`}>
        <X className="w-3 h-3 md:w-3.5 md:h-3.5 text-slate-500" strokeWidth={3} />
      </span>
      <span className="text-slate-500 text-[11px] md:text-base leading-snug">{children}</span>
    </div>
  );
}
