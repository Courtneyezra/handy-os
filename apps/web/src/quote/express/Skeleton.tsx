/**
 * The quote's skeleton while it loads (the handoff's section 3.1): the header, a greeting, the
 * "opening your quote" pill and placeholders shaped like the price card, the handyman row and
 * three jobs.
 *
 * It leaves the moment the quote arrives and never waits on a timer. The customer's name and
 * request are part of the answer it is waiting for, and nothing of them is kept in the browser, so
 * the greeting is plain until the quote itself says more.
 */
import { StickyHeader } from '../Sections';
import './express.css';

export function ExpressSkeleton() {
  return (
    <div className="cq-tw">
      <div className="ex ex-skeleton" aria-busy="true">
        <StickyHeader outline />
        <div className="ex-skeleton-head">
          <h1>Hello,</h1>
          <span className="ex-skeleton-pill" role="status">
            <span className="ex-skeleton-dot" aria-hidden="true" />
            Opening your quote
          </span>
        </div>
        <div className="ex-skeleton-card" aria-hidden="true">
          <span className="ex-bone" style={{ height: 12, width: '40%', margin: '0 auto' }} />
          <span className="ex-bone" style={{ height: 44, width: '50%', margin: '0 auto' }} />
          <span className="ex-bone" style={{ height: 10, width: '66%', margin: '0 auto 6px' }} />
          <div className="ex-bone-row">
            <span className="ex-bone" style={{ width: 56, height: 56, borderRadius: 999, flexShrink: 0 }} />
            <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span className="ex-bone" style={{ height: 12, width: '70%' }} />
              <span className="ex-bone" style={{ height: 10, width: '45%' }} />
            </span>
          </div>
          <span className="ex-bone" style={{ height: 60, borderRadius: 16 }} />
          <span className="ex-bone" style={{ height: 60, borderRadius: 16 }} />
          <span className="ex-bone" style={{ height: 60, borderRadius: 16 }} />
        </div>
      </div>
    </div>
  );
}
