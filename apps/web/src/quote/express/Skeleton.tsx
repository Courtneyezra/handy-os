/**
 * The quote's loading screen: the Handy mark waving in a turning ring over the outline of the quote,
 * which builds line by line.
 *
 * The outline stays until the quote arrives. Only a screen reader hears “Opening your quote”.
 *
 * On a link's first open the router gives it a recap of the real work done for the customer, and
 * lets them read it or go straight to the quote. The same status region announces the recap.
 */
import { useEffect, useRef } from 'react';
import handyMark from '../../assets/handy-mark-large.webp';
import type { Recap } from './recap';
import './express.css';

const OUTLINE = ['title', 'price', 'row', 'row', 'row'];

const READING_MS = 5_000;

export function ExpressSkeleton({ recap, onView }: { recap?: Recap; onView?: () => void }) {
  const steps = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!onView) return;
    // Start the reading time after the last check settles. Reduced motion has no animation to wait for.
    const animations = steps.current?.lastElementChild?.getAnimations?.() ?? [];
    let left = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (!left) timer = setTimeout(onView, READING_MS);
    });
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [onView]);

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
          <section className="ex-skeleton-card ex-recap">
            <div aria-hidden="true">
              <h1>{recap.title}</h1>
              {recap.line && <p>{recap.line}</p>}
              <ul ref={steps}>
                {recap.steps.map((step, index) => (
                  <li key={step} style={{ animationDelay: `${0.05 + index * 0.12}s` }}>
                    {step}
                  </li>
                ))}
              </ul>
            </div>
            <button type="button" className="ex-view-quote" onClick={onView}>
              View quote
            </button>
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
