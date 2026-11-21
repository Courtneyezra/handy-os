/**
 * The page once Handy's price is paid for and no handyman holds the day yet: she is booked on her
 * day, with the first available handyman, named here as soon as one is confirmed. It says only the
 * day booked and what she has paid.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { KeyValue } from '@handy-os/ui';
import { CalendarCheck } from 'lucide-react';
import { bookingLabel, pounds } from '../format';
import { Footer, StickyHeader } from '../Sections';
import '../tailwind.css';
import type { PicksModel } from './model';

export function PicksBooked({
  view,
  booked,
}: {
  view: QuotePageView;
  booked: NonNullable<PicksModel['booked']>;
}) {
  const handyman = booked.handyman?.firstName ?? null;
  const paid = view.booking?.paidPence ?? 0;
  const left = view.booking?.balancePence ?? 0;
  return (
    <div className="cq-tw">
      <div className="min-h-screen bg-slate-50 font-sans text-slate-900">
        <StickyHeader business={view.business} skin={null} />
        <div className="px-4 pt-8 pb-16">
          <section
            aria-label="Your booking"
            className="w-full max-w-lg mx-auto rounded-2xl bg-white shadow-sm ring-1 ring-slate-200 p-6 space-y-4"
          >
            <CalendarCheck className="w-8 h-8 text-[#7DB00E]" aria-hidden="true" />
            <h1 className="text-2xl font-bold">
              You’re booked in{view.customerFirstName ? `, ${view.customerFirstName}` : ''}
            </h1>
            <p className="text-slate-700">{bookingLabel([booked.day], booked.slot)}.</p>
            <p className="text-slate-600 text-[15px]">
              {handyman
                ? `${handyman} is doing your job.`
                : 'Your first available handyman is being confirmed. We will message you his name as soon as he has taken the job.'}
            </p>
            <KeyValue
              rows={[
                ['Paid', pounds(paid)],
                ['Left to pay', left > 0 ? pounds(left) : 'Nothing'],
              ]}
            />
          </section>
        </div>
        <Footer business={view.business} />
      </div>
    </div>
  );
}
