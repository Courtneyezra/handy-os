/**
 * The quote while it loads, drawn as what is about to arrive: Handy AI's price, ready to book, and
 * the handymen's prices on their way. It warms her to the page before it is there: one price she
 * can take now, more coming from the team. The figures are bones until the quote itself arrives.
 *
 * It leaves the moment the quote arrives and never waits on a timer. The customer's name and
 * request are part of the answer it is waiting for, and nothing of them is kept in the browser, so
 * the greeting is plain until the quote itself says more.
 */
import { Check } from 'lucide-react';
import robot from '../../assets/robot-handyman.svg';
import { HANDY_AI_NAME, HANDY_AI_TAGLINE } from '../picks/ChooseHandyman';
import { PricedMark } from '../picks/PricedMark';
import { StickyHeader } from '../Sections';
import './express.css';

export function ExpressSkeleton() {
  return (
    <div className="cq-tw">
      <div className="ex ex-skeleton" aria-busy="true">
        {/* The header the quote opens with: Handy AI, so nothing jumps when it arrives. */}
        <StickyHeader
          skin={{ name: HANDY_AI_NAME, photoUrl: robot, intro: null, trades: [] }}
          tagline={HANDY_AI_TAGLINE}
          priced
          outline
        />
        <div className="ex-skeleton-head">
          <h1>Hello,</h1>
          <span className="ex-skeleton-pill" role="status">
            <span className="ex-skeleton-dot" aria-hidden="true" />
            Opening your quote
          </span>
        </div>
        <div className="ex-skeleton-card">
          <span
            className="ex-bone"
            aria-hidden="true"
            style={{ height: 44, width: '46%', margin: '0 auto' }}
          />
          <span
            className="ex-bone"
            aria-hidden="true"
            style={{ height: 10, width: '62%', margin: '0 auto 6px' }}
          />
          {/* Handy AI's price: ready, the first thing she can book. */}
          <div className="ex-skel-ai">
            <span className="ex-skel-face">
              <img src={robot} alt="" />
            </span>
            <span className="ex-skel-words">
              <b>
                {HANDY_AI_NAME}
                <PricedMark />
              </b>
              <span>
                <Check size={12} strokeWidth={3} aria-hidden="true" />
                Ready to book now
              </span>
            </span>
            <span className="ex-bone" aria-hidden="true" style={{ width: 46, height: 20, flexShrink: 0 }} />
          </div>
          {/* The team's prices: on their way, up to three. */}
          <div className="ex-skel-lobby">
            <span className="ex-skel-ring" aria-hidden="true" />
            <span className="ex-skel-words">
              <b>More prices coming</b>
              <span>Up to 3 from our handymen</span>
            </span>
            <span className="ex-skel-faces" aria-hidden="true">
              <span className="ex-bone" />
              <span className="ex-bone" />
              <span className="ex-bone" />
            </span>
          </div>
          <span className="ex-bone" aria-hidden="true" style={{ height: 56, borderRadius: 16 }} />
          <span className="ex-bone" aria-hidden="true" style={{ height: 56, borderRadius: 16 }} />
        </div>
      </div>
    </div>
  );
}
