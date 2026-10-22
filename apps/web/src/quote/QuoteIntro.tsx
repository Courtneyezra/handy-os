/**
 * The quote's opening, before the price: the loading stage, then the welcome offer on the same
 * screen. Ported from the old app's `QuotePreparingScreen` (the orbit resolving onto the chosen
 * face, then the header sliding up as the offer rises in beneath it) and its `DarkHeroOffer` in
 * welcome-gift mode (pick one small job, its price struck through and FREE).
 *
 * Adapted to what is true when the link opens. The handyman was matched and checked his quote
 * before the link was sent, so the stage never pretends to look for someone: it opens the quote
 * and lands on the one assigned. Its face is his initial; no roster, photo, rating or job count is
 * invented, and the trust line is only what the business has set. The stage waits for the quote
 * itself, never declares progress on a timer, and is skipped on a return visit.
 *
 * The gift and its pool are the API's (`welcomeGift`); the page only records the pick, and the
 * checkout checks it again.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { useEffect, useRef, useState } from 'react';
import { CategoryIcon } from './CategoryIcon';
import { pounds } from './format';

type Gift = NonNullable<QuotePageView['welcomeGift']>;

/** The stage's beats: opening the quote, then the assigned handyman held centre. */
export const INTRO_PACE = { openingMs: 3_200, resolveMs: 1_500 };
/** At most this many gift tiles before "See more": a fifth pushes the button below a phone's fold. */
const TILE_CAP = 4;

export interface QuoteIntroProps {
  /** The quote, once it has loaded. Null while it is being fetched. */
  view: QuotePageView | null;
  /** The stage is done: the quote is next. `gift` is the pick, or null for none. */
  onDone: (gift: string | null) => void;
  pace?: typeof INTRO_PACE;
}

export function QuoteIntro({ view, onDone, pace = INTRO_PACE }: QuoteIntroProps) {
  const reduceMotion = prefersReducedMotion();
  const [opened, setOpened] = useState(false);
  const [resolved, setResolved] = useState(false);
  const [offerShown, setOfferShown] = useState(false);
  const done = useRef(false);
  const finish = (gift: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(gift);
  };

  // The opening beat runs its length once; the quote arriving is what lets it resolve.
  useEffect(() => {
    const t = setTimeout(() => setOpened(true), reduceMotion ? 0 : pace.openingMs);
    return () => clearTimeout(t);
  }, [pace.openingMs, reduceMotion]);
  useEffect(() => {
    if (opened && view) setResolved(true);
  }, [opened, view]);

  const gift = view?.welcomeGift;
  useEffect(() => {
    if (!resolved) return;
    const t = setTimeout(
      () => (gift ? setOfferShown(true) : finish(null)),
      reduceMotion ? 0 : pace.resolveMs,
    );
    return () => clearTimeout(t);
  }, [resolved, gift, pace.resolveMs, reduceMotion]);

  const first = view?.customerFirstName ?? '';
  const name = view?.handymanName ?? null;
  const gotIt = name
    ? `${name}’s got your job${first ? `, ${first}` : ''}`
    : `Your quote is ready${first ? `, ${first}` : ''}`;
  const trust = trustLine(view?.trust);
  const initial = (name ?? view?.business.name ?? 'H').charAt(0).toUpperCase();

  return (
    <div className={`cq-stage${offerShown ? ' cq-stage-offer' : ''}`} aria-busy={!resolved}>
      <div className="cq-wordmark">
        <span className="cq-wordmark-dot" aria-hidden="true" />
        {view?.business.name ?? 'Handy'}
      </div>
      <div className="cq-stage-body">
        {!offerShown && (
          <div className="cq-orbit" role="img" aria-label={resolved ? gotIt : 'Opening your quote'}>
            <span className={`cq-orbit-ring${resolved ? ' cq-fade' : ''}`} aria-hidden="true" />
            <span className={`cq-orbit-spin${resolved ? ' cq-fade' : ''}`} aria-hidden="true">
              {[0, 1, 2, 3, 4].map((i) => (
                <span key={i} className="cq-orbit-dot" style={{ transform: `rotate(${i * 72}deg)` }} />
              ))}
            </span>
            {resolved && (
              <span className="cq-chosen" aria-hidden="true">
                <span className="cq-avatar cq-avatar-big">{initial}</span>
                <span className="cq-check">✓</span>
              </span>
            )}
          </div>
        )}

        {!offerShown &&
          (resolved ? (
            <div className="cq-stage-copy cq-rise">
              <p className="cq-eyebrow-green">{name ? 'Your handyman' : 'Your quote'}</p>
              <h1>{gotIt}</h1>
              {trust && <p className="cq-stage-sub">{trust}</p>}
            </div>
          ) : (
            <div className="cq-stage-copy">
              <h1 className="cq-rise">{first ? `One moment, ${first}.` : 'One moment.'}</h1>
              <p className="cq-stage-sub cq-rise">Opening your checked quote…</p>
            </div>
          ))}

        {offerShown && gift && (
          <>
            <div className="cq-letterhead cq-rise">
              <span className="cq-avatar">{initial}</span>
              <div>
                <b>{gotIt}</b>
                {trust && <div className="cq-stage-sub">{trust}</div>}
              </div>
            </div>
            <WelcomeGift gift={gift} handymanName={name} onDone={finish} />
          </>
        )}
      </div>

      {!offerShown && trust && (
        <p className="cq-trust-strip" aria-hidden={!resolved}>
          {trust}
        </p>
      )}
    </div>
  );
}

/** The welcome offer: one small job, picked from the pool, done free on the same visit. */
function WelcomeGift({
  gift,
  handymanName,
  onDone,
}: {
  gift: Gift;
  handymanName: string | null;
  onDone: (gift: string | null) => void;
}) {
  // The first tile is picked to start with, so the button always claims something; tapping the
  // picked tile clears it, and the link under the button is the way to say no.
  const [picked, setPicked] = useState<string | null>(gift.options[0]?.id ?? null);
  const [all, setAll] = useState(false);
  const shown = all ? gift.options : gift.options.slice(0, TILE_CAP);
  const hidden = gift.options.length - shown.length;
  return (
    <section aria-labelledby="gift-heading" className="cq-offer cq-rise">
      <p className="cq-eyebrow-green">A little welcome from us</p>
      <h1 id="gift-heading" className="cq-offer-title">
        {handymanName ? `While ${handymanName}’s there` : 'While we’re there'}, pick one small job,{' '}
        <span className="cq-underline">on us</span>
      </h1>
      <p className="cq-stage-sub">Your welcome gift, done on the same visit. Choose one:</p>
      <div className="cq-gift-card">
        <div className="cq-gift-grid" role="radiogroup" aria-labelledby="gift-heading">
          {shown.map((option) => {
            const on = picked === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={on}
                className={on ? 'cq-gift-tile cq-gift-tile-on' : 'cq-gift-tile'}
                onClick={() => setPicked(on ? null : option.id)}
              >
                <span className="cq-row cq-sp">
                  <span className="cq-gift-icon" aria-hidden="true">
                    <CategoryIcon category={option.category} />
                  </span>
                  <span className="cq-gift-mark" aria-hidden="true">
                    {on ? '✓' : ''}
                  </span>
                </span>
                <span className="cq-gift-label">{option.label}</span>
                <span className="cq-row cq-gift-price">
                  <s>{pounds(option.listPricePence)}</s>
                  <span className="cq-free">FREE</span>
                </span>
              </button>
            );
          })}
        </div>
        {hidden > 0 && (
          <button type="button" className="cq-link-green" onClick={() => setAll(true)}>
            See {hidden} more option{hidden === 1 ? '' : 's'}
          </button>
        )}
      </div>
      <button type="button" className="cq-cta" onClick={() => onDone(picked)}>
        {picked ? 'Claim my free task' : 'Continue to my price'} <span aria-hidden="true">→</span>
      </button>
      <button type="button" className="cq-decline" onClick={() => onDone(null)}>
        No thanks, just my quote
      </button>
      <p className="cq-fine">
        One free task per new customer, done alongside your booked job. You’ll see it on your quote as a £0
        line.
      </p>
    </section>
  );
}

/** What the business has set to say about itself. Nothing is said that it has not set. */
export function trustLine(trust: QuotePageView['trust']): string | null {
  if (!trust) return null;
  const parts = [trust.rating, trust.insured, trust.identity].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(' · ') : null;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  );
}
