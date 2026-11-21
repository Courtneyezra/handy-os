/**
 * The quote page when Handy has no price to book at once: the job is not one the model is confident
 * of. It opens with Handy's guide range, then "Choose your handyman" as named offers arrive, and a
 * calm "Prices are coming" while none have. Nothing here can be booked until a handyman has put his
 * price forward: there is no "first available" and no Book button until one is selected.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { MotionConfig } from 'framer-motion';
import { ShieldCheck } from 'lucide-react';
import { pounds } from '../format';
import { CHIPS } from '../QuoteCard';
import { Explanation } from '../QuotePage';
import { Footer, Guarantee, MeetHandyman, StickyHeader, ValueHero, WhyNotCheaper } from '../Sections';
import '../tailwind.css';
import '../express/express.css';
import { ChooseHandyman } from './ChooseHandyman';
import './picks.css';
import { PicksBar } from './PicksBar';
import { viewAs, type PicksPage } from './usePicksPage';

export function PicksOnlyPage({ view, picks }: { view: QuotePageView; picks: PicksPage }) {
  const { offer } = picks.selection;
  // Nobody holds the job until a handyman is picked: the page is Handy's own until then.
  const as = viewAs({ ...view, handymanName: null, skin: null }, offer);
  const guide = picks.view.guide;
  const jobs =
    picks.view.jobs.length > 0 ? picks.view.jobs : (view.quote?.lines.map((l) => l.description) ?? []);
  return (
    <MotionConfig reducedMotion="user">
      <div className="cq-tw">
        <div className="ex min-h-screen bg-slate-50 font-sans relative text-slate-900">
          <StickyHeader business={view.business} skin={as.skin ?? null} outline />
          <ValueHero view={view}>
            {view.quote?.explanation && <Explanation text={view.quote.explanation} />}
          </ValueHero>
          <div className="relative z-30 -mt-20 mb-4 px-4">
            <div className="w-full max-w-lg mx-auto">
              <div className="bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 rounded-3xl overflow-hidden shadow-2xl">
                <div className="p-6 text-center" role="region" aria-label="Your price">
                  {offer ? (
                    <>
                      <div className="text-slate-400 text-sm mb-1">{offer.firstName}&rsquo;s price</div>
                      <div className="text-5xl font-black tabular-nums text-white" data-testid="quote-total">
                        {pounds(offer.pricePence)}
                      </div>
                      <div className="text-xs mt-1 leading-snug">
                        <span className="font-bold text-white">All-in fixed price.</span>{' '}
                        <span style={{ color: 'var(--quote-green)' }}>
                          Just {pounds(offer.depositPence)} to reserve today.
                        </span>
                      </div>
                      {guide && (
                        <p className="pk-guide">
                          Handy&rsquo;s guide for this job: {pounds(guide.lowPence)} to{' '}
                          {pounds(guide.highPence)}
                        </p>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="text-slate-400 text-sm mb-1">Handy&rsquo;s guide for this job</div>
                      {guide ? (
                        <div
                          className="text-4xl font-black tabular-nums text-white"
                          data-testid="quote-guide"
                        >
                          {pounds(guide.lowPence)} to {pounds(guide.highPence)}
                        </div>
                      ) : (
                        <div className="text-2xl font-black text-white">Prices are coming</div>
                      )}
                      <p className="text-xs mt-1 text-slate-300">
                        Handymen name a fixed price within this guide. Pick one to book.
                      </p>
                    </>
                  )}
                  {jobs.length > 0 && (
                    <ul className="pk-jobs" aria-label="The jobs">
                      {jobs.map((job) => (
                        <li key={job}>{job}</li>
                      ))}
                    </ul>
                  )}
                  <ChooseHandyman
                    picks={picks.view}
                    selection={picks.selection}
                    windowOpen={picks.windowOpen}
                  />
                  <div className="mt-3 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-[10.5px] font-medium">
                    {CHIPS.map((item) => (
                      <span
                        key={item.label}
                        className="inline-flex items-center gap-1 whitespace-nowrap [&>svg]:w-3.5 [&>svg]:h-3.5 [&>svg]:text-[#7DB00E] text-slate-200"
                      >
                        {item.icon}
                        {item.label}
                      </span>
                    ))}
                  </div>
                  <p className="ex-fixed">
                    <ShieldCheck size={16} strokeWidth={2.2} aria-hidden="true" />
                    <span>
                      <strong className="text-white">Fixed price.</strong> If extra work is needed, you accept
                      a revised quote before it starts.
                    </span>
                  </p>
                </div>
              </div>
            </div>
          </div>
          <WhyNotCheaper view={view} />
          <MeetHandyman view={as} minutes={view.quote?.estimatedMinutes} />
          <Guarantee
            businessName={view.business.name}
            trust={view.trust}
            imageUrl={as.skin?.scenes?.guarantee}
          />
          <Footer business={view.business} />
          <div className="h-48 bg-slate-50" aria-hidden="true" />
          {offer && picks.day && (
            <PicksBar
              offer={offer}
              day={picks.day}
              theme="dark"
              busy={picks.busy}
              problem={picks.problem}
              onBook={picks.book}
            />
          )}
        </div>
      </div>
    </MotionConfig>
  );
}
