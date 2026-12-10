/**
 * The quote's loading screen: the Handy mark waving in a turning ring over the outline of the quote,
 * which builds line by line.
 *
 * It leaves the moment the quote arrives. It says nothing on screen; a screen reader is told the
 * quote is opening.
 *
 * On a link's first open the router gives it a recap of the real work done for the customer, and
 * holds it about two seconds. One status region stays mounted from the outline through the recap and
 * changes its words, so a screen reader announces the recap's text, which is also on screen.
 */
import handyMark from '../../assets/handy-mark-large.webp';
import type { Recap } from './recap';
import './express.css';

const OUTLINE = ['title', 'price', 'row', 'row', 'row'];

export function ExpressSkeleton({ recap }: { recap?: Recap | undefined }) {
  return (
    <div className="cq-tw">
      <div className="ex ex-skeleton" aria-busy={recap ? undefined : true}>
        <span className="ex-sr" role="status">
          {recap
            ? [recap.title, recap.line, ...recap.steps].filter(Boolean).join('. ')
            : 'Opening your quote'}
        </span>
        <div className="ex-load-mark" aria-hidden="true">
          <svg viewBox="0 0 104 104">
            <circle cx="52" cy="52" r="49" />
          </svg>
          <img src={handyMark} alt="" width={84} height={84} />
        </div>
        {recap ? (
          <section className="ex-skeleton-card ex-recap" aria-hidden="true">
            <h1>{recap.title}</h1>
            {recap.line && <p>{recap.line}</p>}
            <ul>
              {recap.steps.map((step, index) => (
                <li key={step} style={{ animationDelay: `${0.05 + index * 0.12}s` }}>
                  {step}
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <div className="ex-skeleton-card" aria-hidden="true">
            {OUTLINE.map((part, index) => (
              <span key={index} className="ex-bone" data-part={part} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
