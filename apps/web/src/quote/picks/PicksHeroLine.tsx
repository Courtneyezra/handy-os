/**
 * The offer in one line, in the hero, before she scrolls: Handy AI's price is ready to book, and the
 * handymen are pricing now, with the time left. As prices arrive it counts them. A tap takes her to
 * the choices. Every figure is the picks view's: how many handymen can see the job, the offers in,
 * and when the window closes.
 */
import { JOB_OFFER_WINDOW_MINUTES } from '@handy-os/contracts';
import { ChevronDown } from 'lucide-react';
import { useNow } from '../../lib/clock';
import robot from '../../assets/robot-handyman.svg';
import './picks.css';
import type { PicksModel } from './model';

/** The most named offers a job shows. */
const SHOWN = 3;

/** The line's two halves: Handy AI's (while no price is in) and the team's. */
export function heroParts(picks: PicksModel, open: boolean): { ai: string | null; team: string | null } {
  const n = picks.offers.length;
  let team: string | null;
  if (n > 0) {
    const inWords = `${n} price${n === 1 ? '' : 's'} in`;
    team =
      open && n < SHOWN
        ? `${inWords} · ${SHOWN - n === 1 ? '1 more may come' : `${SHOWN - n} more may come`}`
        : inWords;
  } else if (open)
    team = picks.handymenLooking > 0 ? `${picks.handymenLooking} handymen pricing` : 'Handymen pricing';
  else team = picks.pricesComing ? 'Prices on their way' : null;
  // With prices in, the count says it all; before then, Handy AI's price leads.
  return { ai: picks.instant && n === 0 ? 'Handy AI ready' : null, team };
}

export function heroWords(picks: PicksModel, open: boolean): string | null {
  const { ai, team } = heroParts(picks, open);
  return [ai, team].filter(Boolean).join(' · ') || null;
}

export function PicksHeroLine({ picks, open }: { picks: PicksModel; open: boolean }) {
  const now = useNow(1_000);
  const words = heroWords(picks, open);
  if (!words) return null;
  const { ai, team } = heroParts(picks, open);
  const closes = open && picks.offersCloseAt ? Date.parse(picks.offersCloseAt) : null;
  const left =
    closes === null ? null : Math.min(JOB_OFFER_WINDOW_MINUTES * 60_000, Math.max(0, closes - now.getTime()));
  const clock =
    left === null
      ? null
      : `${Math.floor(left / 60_000)}:${String(Math.floor((left % 60_000) / 1_000)).padStart(2, '0')}`;
  // The faces of the handymen whose prices are in, else three blanks for the team at work.
  const faces = picks.offers.slice(0, SHOWN);
  return (
    <button
      type="button"
      className="pk-hero-line"
      aria-label={`See your choices: ${words}${clock ? `, ${clock} left` : ''}`}
      onClick={() =>
        document.getElementById('pk-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    >
      {ai && (
        <span className="pk-hero-ai" aria-hidden="true">
          <img src={robot} alt="" />
          {ai}
        </span>
      )}
      {team && (
        <span className="pk-hero-team" aria-hidden="true">
          <span className="pk-hero-faces">
            {faces.length > 0
              ? faces.map((o) =>
                  o.photoUrl ? (
                    <img key={o.id} src={o.photoUrl} alt="" />
                  ) : (
                    <i key={o.id}>{o.firstName.charAt(0)}</i>
                  ),
                )
              : [0, 1, 2].map((k) => <i key={k} />)}
          </span>
          {team}
          {clock && <b className="pk-hero-clock">{clock}</b>}
          <ChevronDown size={14} strokeWidth={2.6} />
        </span>
      )}
    </button>
  );
}
