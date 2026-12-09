/**
 * The welcome gift's promo card (the handoff's section 3.2): one small job, done free on the same
 * visit, for a customer the business has had no paid job from. One is picked on arrival, since it
 * costs nothing; "No thanks" takes it off and "Add it back" returns it.
 *
 * The gifts, what each is worth and who may have one are the API's (`welcomeGift`); the card shows
 * the first three and the checkout checks the pick again. It says only what is true: the price is
 * held until the quote's own lock ends. The gift is the customer's while they are eligible, so the
 * card does not say it lapses with the price.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { Check, Clock, Gift } from 'lucide-react';
import { CategoryIcon } from '../CategoryIcon';
import { pounds } from '../format';

type Offer = NonNullable<QuotePageView['welcomeGift']>;

/** As many tiles as fit one row of the card at 390px. */
export const GIFT_TILES = 3;

export function giftTiles(offer: Offer): Offer['options'] {
  return offer.options.slice(0, GIFT_TILES);
}

export function GiftCard({
  offer,
  picked,
  paused,
  handymanName,
  heldUntil,
  onPick,
  onDecline,
  onRestore,
}: {
  offer: Offer;
  /** The gift on the visit, by id. Null once the customer has said no thanks. */
  picked: string | null;
  /** The jobs kept no longer reach the gift's floor: it waits until they do. */
  paused: boolean;
  handymanName: string | null;
  /** When the price stops being held, as words. Null before the lock has started. */
  heldUntil: string | null;
  onPick: (id: string) => void;
  onDecline: () => void;
  onRestore: () => void;
}) {
  const tiles = giftTiles(offer);
  const worth = Math.max(...tiles.map((option) => option.listPricePence));
  return (
    <section className="ex-gift" aria-labelledby="ex-gift-title">
      <span className="ex-gift-glow" aria-hidden="true" />
      <span className="ex-gift-sweep" aria-hidden="true" />
      <div className="ex-gift-head">
        <span className="ex-gift-icon" aria-hidden="true">
          <Gift size={24} strokeWidth={2.2} />
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="ex-gift-ribbon">{offer.offerName ?? 'Welcome gift'}</div>
          <h3 id="ex-gift-title">One extra job, free</h3>
          <div className="ex-gift-sub">
            Worth up to {pounds(worth)} · {handymanName ?? 'We'} {handymanName ? 'does' : 'do'} it on the same
            visit
          </div>
        </div>
      </div>
      <div className="ex-gift-tiles" role="radiogroup" aria-labelledby="ex-gift-title">
        {tiles.map((option) => {
          const on = picked === option.id;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={on}
              className="ex-gift-tile"
              onClick={() => onPick(option.id)}
            >
              {on && (
                <span className="ex-gift-tick" aria-hidden="true">
                  <Check size={13} strokeWidth={3.4} />
                </span>
              )}
              <span className="ex-gift-tile-icon" aria-hidden="true">
                <CategoryIcon category={option.category} className="w-5 h-5" strokeWidth={2.2} />
              </span>
              <span className="ex-gift-tile-name">{option.label}</span>
              <span className="ex-gift-tile-free">Free</span>
            </button>
          );
        })}
      </div>
      <div className="ex-gift-foot">
        <span role={paused ? 'status' : undefined}>
          <Clock size={13} strokeWidth={2.4} aria-hidden="true" />
          {paused
            ? `Yours with ${pounds(offer.minQuotePence)} or more of jobs on the visit`
            : heldUntil
              ? `Your price is held till ${heldUntil}`
              : 'Done on the same visit'}
        </span>
        <button type="button" className="ex-gift-no" onClick={picked ? onDecline : onRestore}>
          {picked ? 'No thanks' : 'Add it back'}
        </button>
      </div>
    </section>
  );
}
