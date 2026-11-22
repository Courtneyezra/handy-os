/**
 * "Choose your handyman": one sliding row of days, lit where someone can come, over up to three
 * cards that fill in as offers arrive, soonest date first. With an instant price the first card is
 * Handy's own price with the first available handyman, so the customer can always go back to it.
 *
 * A tapped day keeps the handymen who can come that day and dims the rest; a tapped card moves the
 * row to his day. The section decides nothing: the offers, their order's inputs, every price and
 * every day are what the API answered. It reports which card was tapped and which day.
 */
import { Clock } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { pounds } from '../format';
import { dateOf, longDay, weekdayOf } from '../express/choice';
import '../express/express.css';
import './picks.css';
import type { PickOffer, PicksModel } from './model';
import type { PickSelection } from './usePicks';

export const NEW_TO_HANDY = 'New to Handy';
export const VETTED_WORDS = 'ID and insurance checked · Handy guarantee';

/** "Handy's guide for this job: £185 to £225". */
export const guideWords = (guide: NonNullable<PicksModel['guide']>) =>
  `Handy's guide for this job: ${pounds(guide.lowPence)} to ${pounds(guide.highPence)}`;

/** The days the first available handyman can come, as the page's own diary offers them. */
export interface FirstAvailableDays {
  days: { day: string; nearby: boolean; pricePence: number | null }[];
  /** The day chosen for him, if one is. */
  day: string | null;
  choose: (day: string) => void;
}

/** The row runs at least a fortnight from its first lit day. */
const ROW_DAYS = 14;
const DAY_MS = 86_400_000;
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

export function ChooseHandyman({
  picks,
  selection,
  windowOpen,
  firstAvailable = null,
}: {
  picks: PicksModel;
  selection: PickSelection;
  /** The ten minutes for offers have not ended. */
  windowOpen: boolean;
  /** Handy's own diary for the first available handyman; absent where there is no instant price. */
  firstAvailable?: FirstAvailableDays | null;
}) {
  const offers = picks.offers;
  const { offer: selected } = selection;
  const waiting = offers.length === 0;
  const pool = picks.instant ? firstAvailable : null;
  const poolDays = new Map((pool?.days ?? []).map((cell) => [cell.day, cell]));
  const day = selected ? selected.day : (pool?.day ?? null);
  const onDay = (d: string) => {
    if (selected?.day === d) return;
    if (poolDays.has(d)) {
      selection.select(null);
      pool!.choose(d);
      return;
    }
    const first = offers.find((o) => o.day === d);
    if (first) selection.select(first.id);
  };
  const pickFirstAvailable = () => {
    selection.select(null);
    if (pool && !(pool.day && poolDays.has(pool.day)) && pool.days[0]) pool.choose(pool.days[0].day);
  };
  return (
    <section className="pk" aria-labelledby="pk-title">
      <h2 id="pk-title" className="pk-cap">
        Choose your handyman
      </h2>
      <DayRow poolDays={poolDays} offers={offers} day={day} onDay={onDay} />
      {waiting && !picks.instant && (
        <div className="pk-coming" role="status">
          <span className="pk-pulse" aria-hidden="true" />
          <div>
            <b>Prices are coming</b>
            <p>
              {picks.pricesComing
                ? 'Prices from our handymen are on their way. This page fills in by itself, so you can leave it open.'
                : 'Handymen near you are looking at your job now. This page fills in by itself, so you can leave it open.'}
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
              data-away={day !== null && !poolDays.has(day)}
              aria-pressed={selected === null}
              onClick={pickFirstAvailable}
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
              away={day !== null && offer.day !== day}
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
    </section>
  );
}

function OfferCard({
  offer,
  on,
  away,
  onTap,
}: {
  offer: PickOffer;
  on: boolean;
  /** He cannot come on the day the customer has picked. */
  away: boolean;
  onTap: () => void;
}) {
  const fresh = offer.newToHandy;
  return (
    <button type="button" className="pk-card" data-on={on} data-away={away} aria-pressed={on} onClick={onTap}>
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
                {offer.jobsDone > 0 && ` · ${offer.jobsDone} ${offer.jobsDone === 1 ? 'job' : 'jobs'}`}
              </>
            )}
            {offer.distanceMiles !== null && ` · ${offer.distanceMiles.toFixed(1)} mi`}
          </p>
        </div>
        <div className="pk-end">
          <p className="pk-price">{pounds(offer.pricePence)}</p>
          <p className="pk-date">{longDay(offer.day)}</p>
        </div>
      </div>
      <p className="pk-extra">
        <span>Free extra</span> {offer.freeExtra}
      </p>
    </button>
  );
}

/**
 * One sliding row of days from the first a handyman can come: a day is lit when the first available
 * handyman or a named one can come, and only a lit day can be tapped.
 */
function DayRow({
  poolDays,
  offers,
  day,
  onDay,
}: {
  poolDays: ReadonlyMap<string, FirstAvailableDays['days'][number]>;
  offers: readonly PickOffer[];
  day: string | null;
  onDay: (day: string) => void;
}) {
  const row = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const on = row.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    on?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }, [day]);
  const lit = [...new Set([...poolDays.keys(), ...offers.map((o) => o.day)])].sort();
  const first = lit[0];
  const last = lit.at(-1);
  if (!first || !last) return null;
  const length = Math.max(
    ROW_DAYS,
    Math.round((Date.parse(`${last}T12:00:00Z`) - Date.parse(`${first}T12:00:00Z`)) / DAY_MS) + 1,
  );
  const days = Array.from({ length }, (_, i) => addDays(first, i));
  return (
    <div className="pk-days">
      <p>
        <strong>Earliest: {longDay(first)}</strong>
      </p>
      <ul ref={row} aria-label="Pick a day">
        {days.map((d) => {
          const cell = poolDays.get(d);
          const who = offers.filter((o) => o.day === d);
          const open = Boolean(cell) || who.length > 0;
          const on = d === day;
          return (
            <li key={d}>
              <button
                type="button"
                className="ex-strip-day"
                data-open={open}
                data-nearby={cell?.nearby ?? false}
                aria-pressed={on}
                disabled={!open}
                aria-label={`${longDay(d)}${open ? '' : ', nobody free'}${on ? ', your day' : ''}`}
                onClick={() => onDay(d)}
              >
                <span className="ex-strip-dow">{weekdayOf(d)}</span>
                <span className="ex-strip-num">{dateOf(d)}</span>
                <span className="ex-strip-tag">{on ? 'Your day' : open ? <i className="pk-dot" /> : ''}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
