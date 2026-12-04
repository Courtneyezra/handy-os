/**
 * The quote's loading screen: the Handy mark waving in a turning ring over the outline of the quote,
 * which builds line by line.
 *
 * It leaves the moment the quote arrives and never waits on a timer. It says nothing on screen; a
 * screen reader is told the quote is opening.
 */
import handyMark from '../../assets/handy-mark-large.webp';
import './express.css';

const OUTLINE = ['title', 'price', 'row', 'row', 'row'];

export function ExpressSkeleton() {
  return (
    <div className="cq-tw">
      <div className="ex ex-skeleton" aria-busy="true">
        <span className="ex-sr" role="status">
          Opening your quote
        </span>
        <div className="ex-load-mark" aria-hidden="true">
          <svg viewBox="0 0 104 104">
            <circle cx="52" cy="52" r="49" />
          </svg>
          <img src={handyMark} alt="" width={84} height={84} />
        </div>
        <div className="ex-skeleton-card" aria-hidden="true">
          {OUTLINE.map((part, index) => (
            <span key={index} className="ex-bone" data-part={part} />
          ))}
        </div>
      </div>
    </div>
  );
}
