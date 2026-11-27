/**
 * The handymen's prices on a job with no instant price to book (Ben keeps it to the guide, or it is
 * not judged yet): Handy's guide, which the handymen price within, and their offers under it as slim
 * rows, soonest date first. A row shows his price, his day, one trust signal (his rating, or New)
 * and his free extra, and nothing else. Until the first price comes, the panel is the handymen at
 * work on her job.
 *
 * With an instant price the page leads with that one price instead (`YourPrice`).
 *
 * The section decides nothing: the offers, their order's inputs, every price and every day are what
 * the API answered. It reports which row was tapped.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { Check } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import robot from '../../assets/robot-handyman.svg';
import { pounds } from '../format';
import { longDay } from '../express/choice';
import '../express/express.css';
import { DayChips, Extra, starsOf } from './parts';
import { Reviewing } from './Reviewing';
import { useHoldPlace } from './useHoldPlace';
import './picks.css';
import type { PicksModel } from './model';
import type { PickSelection } from './usePicks';

/** The most named offers a job shows. */
const JOB_OFFER_CAP_SHOWN = 3;

/** Who prices the instant price: named only in its byline and the opening, never as a person. */
export const HANDY_AI_NAME = 'Handy AI';
/** What the lobby says while no handyman has priced yet. */
export const REVIEW_TITLE = 'Handymen are pricing your job';
/**
 * Under the lobby's animation: when prices come, honestly and with no clock. Handymen are on the
 * tools, so no countdown or timing promise is ever shown (the founder's decision of 23 Nov 2026).
 */
export const REVIEW_NOTE = 'Our handymen send their prices between jobs, usually the same day.';
export const HANDY_AI_TAGLINE = 'Completed by Handymen';
/** The heading over the handymen's prices: they may come in lower or higher, sooner or later. */
export const LOBBY_TITLE = 'Prices from the Handy team';
/** Said once for every handyman, in the opening: each is vetted. */
export const VETTED_WORDS = 'Every handyman is ID-checked, insured and backed by Handy’s guarantee';

/** "Handy's guide for this job: £185 to £225". */
export const guideWords = (guide: NonNullable<PicksModel['guide']>) =>
  `Handy's guide for this job: ${pounds(guide.lowPence)} to ${pounds(guide.highPence)}`;

export function ChooseHandyman({
  picks,
  selection,
  windowOpen,
  media = [],
  fresh,
}: {
  picks: PicksModel;
  selection: PickSelection;
  /**
   * The offer window has not ended: more prices may still come. Never shown as a time; the lobby
   * stands whatever it says while no handyman has priced.
   */
  windowOpen: boolean;
  /** Her own photos and videos of the job: the lobby's frames show them while it waits. */
  media?: NonNullable<QuotePageView['customerMedia']>;
  /** The handymen's prices new to her since she last looked, or arriving while she looks: tagged "Just in", so it is never taken for "New to Handy". */
  fresh?: ReadonlySet<string>;
}) {
  const offers = picks.offers;
  const { offer: selected, day: selectedDay } = selection;
  const waiting = offers.length === 0;
  const lobby = useRef<HTMLUListElement>(null);
  useHoldPlace(lobby, true);
  return (
    <section className="pk" aria-labelledby="pk-title">
      <h2 id="pk-title" className="pk-cap">
        How would you like it done?
      </h2>
      <ul className="pk-list" aria-label="Handymen">
        {picks.guide && (
          // No Handy AI price on this job: its guide, which the handymen price within. Not bookable.
          <li>
            <div className="pk-card pk-ai-guide" role="note" aria-label={`${HANDY_AI_NAME} guide`}>
              <div className="pk-head">
                <span className="pk-face" aria-hidden="true">
                  <img src={robot} alt="" />
                </span>
                <div className="pk-who">
                  <p className="pk-name">{HANDY_AI_NAME}</p>
                  <p className="pk-sub">
                    Guide {pounds(picks.guide.lowPence)} to {pounds(picks.guide.highPence)}. Our handymen
                    price within it.
                  </p>
                </div>
              </div>
            </div>
          </li>
        )}
        {/* One open panel, always: until the first price it is the handymen at work on her job. */}
        <li className="pk-box-wrap">
          <ul ref={lobby} className="pk-box" aria-label={LOBBY_TITLE}>
            {offers.map((offer) => {
              const on = selected?.id === offer.id;
              // His held day until she picks another of his days on this row.
              const day = on && selectedDay ? selectedDay : offer.day;
              return (
                <li key={offer.id}>
                  <HandymanRow
                    on={on}
                    name={`${offer.firstName}, ${longDay(day)}`}
                    firstName={offer.firstName}
                    stars={starsOf(offer)}
                    pricePence={offer.pricePence}
                    extra={offer.freeExtra}
                    picture={offer.photoUrl}
                    initial={offer.firstName.charAt(0).toUpperCase()}
                    onTap={() => selection.select(offer.id, on ? day : undefined)}
                    off={offer.unbookable ? `${offer.firstName}’s price is for all your jobs` : null}
                    isNew={fresh?.has(offer.id) ?? false}
                  >
                    <DayChips
                      who={offer.firstName}
                      days={offer.days.map((d) => d.day)}
                      on={day}
                      onPick={(picked) => selection.select(offer.id, picked)}
                    />
                  </HandymanRow>
                </li>
              );
            })}
            {waiting && (
              <li>
                <Reviewing title={REVIEW_TITLE} note={REVIEW_NOTE} media={media} />
              </li>
            )}
            {/* After the first price, how many more may come; never when, and only while they may. */}
            {!waiting && windowOpen && offers.length < JOB_OFFER_CAP_SHOWN && (
              <li className="pk-loading" role="status">
                <span className="pk-loading-words">
                  {comingWords(JOB_OFFER_CAP_SHOWN - offers.length, offers.length)}
                  <span className="pk-dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                </span>
              </li>
            )}
          </ul>
        </li>
      </ul>
    </section>
  );
}

/**
 * A handyman's slim row: his name with his stars ("★ 4.9", or "★ New" for one new to Handy) on one
 * line, his days as chips directly under it, his price on the right and his free extra below. The
 * whole row picks him on the day lit; a chip picks him on that day.
 */
function HandymanRow({
  on,
  name,
  firstName,
  stars,
  pricePence,
  extra,
  picture,
  initial,
  onTap,
  children,
  off = null,
  isNew = false,
}: {
  /** His price is new to her: tagged, and lit as it arrives. */
  isNew?: boolean;
  /** Why he cannot be picked as things stand, said on his row in place of his free extra; null when he can. */
  off?: string | null;
  on: boolean;
  /** What a screen reader calls the row: who, and the day picked. */
  name: string;
  firstName: string;
  stars: string;
  pricePence: number;
  extra: string;
  picture: string | null;
  initial: string;
  onTap: () => void;
  /** His days, as chips. */
  children: ReactNode;
}) {
  return (
    <div
      className="pk-card"
      data-on={on}
      data-compact={true}
      data-off={off ? 'true' : undefined}
      data-new={isNew ? 'true' : undefined}
    >
      <div className="pk-head">
        <span className="pk-face" aria-hidden="true">
          {picture ? <img src={picture} alt="" /> : initial}
          <span className="pk-tick">{on && <Check size={11} strokeWidth={3.5} />}</span>
        </span>
        <div className="pk-who">
          {/* The row's one choice: stretched over the whole row, under his day chips. */}
          <button
            type="button"
            className="pk-pick pk-row-pick"
            aria-pressed={on}
            aria-label={off ? `${name}: ${off}` : name}
            aria-disabled={off ? true : undefined}
            onClick={off ? undefined : onTap}
          >
            <span className="pk-name">
              {firstName}
              <span className="pk-stars">★ {stars}</span>
              {isNew && <span className="pk-new">Just in</span>}
            </span>
          </button>
          {children}
        </div>
        <p className="pk-price">{pounds(pricePence)}</p>
      </div>
      {off ? <p className="pk-off">{off}</p> : <Extra extra={extra} />}
    </div>
  );
}

/**
 * What the loading line says of the places still open: at most three prices show, so it counts
 * down as they arrive. "Up to 3 prices coming", "Up to 2 more coming", "1 more may come".
 */
export function comingWords(open: number, arrived: number): string {
  if (open <= 0) return '';
  if (arrived === 0) return `Up to ${open} prices coming`;
  return open === 1 ? '1 more may come' : `Up to ${open} more coming`;
}
