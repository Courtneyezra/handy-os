/**
 * "Choose your handyman": up to three cards that fill in as offers arrive, soonest date first, and
 * the selected handyman's diary under them. With an instant price the first card is Handy's own
 * price with the first available handyman, so the customer can always go back to it.
 *
 * The section decides nothing: the offers, their order's inputs, every price and every day are what
 * the API answered. It reports which card was tapped and which day.
 */
import { Check, Clock } from 'lucide-react';
import { pounds } from '../format';
import { dateOf, longDay, weekdayOf } from '../express/choice';
import '../express/express.css';
import './picks.css';
import { inShownOrder, type PickOffer, type PicksView } from './contract';
import type { PickSelection } from './usePicks';

export const NEW_TO_HANDY = 'New to Handy';
export const VETTED_WORDS = 'ID and insurance checked · Handy guarantee';

/** "Handy's guide for this job: £185 to £225". */
export const guideWords = (guide: NonNullable<PicksView['guide']>) =>
  `Handy's guide for this job: ${pounds(guide.lowPence)} to ${pounds(guide.highPence)}`;

export function ChooseHandyman({
  picks,
  selection,
  windowOpen,
}: {
  picks: PicksView;
  selection: PickSelection;
  /** The ten minutes for offers have not ended. */
  windowOpen: boolean;
}) {
  const offers = inShownOrder(picks.offers);
  const { offer: selected } = selection;
  const waiting = offers.length === 0;
  return (
    <section className="pk" aria-labelledby="pk-title">
      <h2 id="pk-title" className="pk-cap">
        Choose your handyman
      </h2>
      {waiting && !picks.instant && (
        <div className="pk-coming" role="status">
          <span className="pk-pulse" aria-hidden="true" />
          <div>
            <b>Prices are coming</b>
            <p>
              Handymen near you are looking at your job now. This page fills in by itself, so you can leave it
              open.
            </p>
          </div>
        </div>
      )}
      <ul className="pk-list" aria-label="Handymen">
        {picks.instant && (
          <li>
            <button
              type="button"
              className="pk-card"
              data-on={selected === null}
              aria-pressed={selected === null}
              onClick={() => selection.select(null)}
            >
              <div className="pk-head">
                <span className="pk-av" data-handy="true" aria-hidden="true">
                  H
                </span>
                <div className="pk-who">
                  <p className="pk-name">
                    First available handyman
                    {selected === null && <span className="pk-tag">Your pick</span>}
                  </p>
                  <p className="pk-sub">Handy&rsquo;s price · booked at once · named once he is confirmed</p>
                </div>
                <div className="pk-end">
                  <p className="pk-price">{pounds(picks.instant.pricePence)}</p>
                </div>
              </div>
            </button>
          </li>
        )}
        {offers.map((offer) => (
          <li key={offer.id}>
            <OfferCard
              offer={offer}
              on={selected?.id === offer.id}
              onTap={() => selection.select(offer.id)}
            />
          </li>
        ))}
        {!waiting && offers.length < 3 && windowOpen && (
          <li className="pk-slot" aria-hidden="true">
            <Clock size={14} strokeWidth={2.2} /> Another price may still arrive
          </li>
        )}
      </ul>
      {waiting && picks.instant && windowOpen && (
        <p className="pk-note" role="status">
          Handymen may name their own price in the next few minutes. This page fills in by itself.
        </p>
      )}
      {selected && <Diary offer={selected} selection={selection} />}
    </section>
  );
}

function OfferCard({ offer, on, onTap }: { offer: PickOffer; on: boolean; onTap: () => void }) {
  const fresh = offer.newToHandy;
  const first = offer.days[0]!;
  return (
    <button type="button" className="pk-card" data-on={on} aria-pressed={on} onClick={onTap}>
      <div className="pk-head">
        <span className="pk-av" aria-hidden="true">
          {offer.firstName.charAt(0).toUpperCase()}
        </span>
        <div className="pk-who">
          <p className="pk-name">
            {offer.firstName}
            {on && <span className="pk-tag">Your pick</span>}
            {fresh && <span className="pk-new">{NEW_TO_HANDY}</span>}
          </p>
          <p className="pk-sub">
            {fresh ? (
              VETTED_WORDS
            ) : (
              <>
                ★ {offer.rating?.toFixed(1)}
                {offer.jobsDone !== null && ` · ${offer.jobsDone} ${offer.jobsDone === 1 ? 'job' : 'jobs'}`}
              </>
            )}
            {offer.distanceMiles !== null && ` · ${offer.distanceMiles.toFixed(1)} mi`}
          </p>
        </div>
        <div className="pk-end">
          <p className="pk-price">{pounds(offer.pricePence)}</p>
          <p className="pk-date">{longDay(first.day)}</p>
        </div>
      </div>
      <p className="pk-extra">
        <span>Free extra</span> {offer.freeExtra}
      </p>
    </button>
  );
}

/** The selected handyman's own days: booking books him on the one picked. */
function Diary({ offer, selection }: { offer: PickOffer; selection: PickSelection }) {
  return (
    <div className="pk-diary">
      <p className="pk-cap">{offer.firstName}&rsquo;s diary</p>
      <ul aria-label={`${offer.firstName}'s days`}>
        {offer.days.slice(0, 6).map((d, index) => {
          const on = index === selection.dayIndex;
          return (
            <li key={d.day}>
              <button
                type="button"
                className="ex-strip-day"
                aria-pressed={on}
                aria-label={`${longDay(d.day)}${on ? ', your day' : ''}`}
                onClick={() => selection.pickDay(index)}
              >
                <span className="ex-strip-dow">{weekdayOf(d.day)}</span>
                <span className="ex-strip-num">{dateOf(d.day)}</span>
                <span className="ex-strip-tag">{on ? <Check size={9} strokeWidth={3.5} /> : ''}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
