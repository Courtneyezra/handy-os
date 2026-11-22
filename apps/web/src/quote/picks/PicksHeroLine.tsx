/**
 * The offer in one line, in the hero, before she scrolls: Handy AI's price is ready to book, and the
 * handymen are pricing now, with the time left. As prices arrive it counts them. A tap takes her to
 * the choices. Every figure is the picks view's: how many handymen can see the job, the offers in,
 * and when the window closes.
 */
import { JOB_OFFER_WINDOW_MINUTES } from '@handy-os/contracts';
import { ChevronDown } from 'lucide-react';
import { useNow } from '../../lib/clock';
import './picks.css';
import type { PicksModel } from './model';

/** The most named offers a job shows. */
const SHOWN = 3;

export function heroWords(picks: PicksModel, open: boolean): string | null {
  const ai = picks.instant ? 'Handy AI ready' : null;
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
  const words = n > 0 ? [team] : [ai, team];
  const line = words.filter(Boolean).join(' · ');
  return line || null;
}

export function PicksHeroLine({ picks, open }: { picks: PicksModel; open: boolean }) {
  const now = useNow(1_000);
  const words = heroWords(picks, open);
  if (!words) return null;
  const closes = open && picks.offersCloseAt ? Date.parse(picks.offersCloseAt) : null;
  const left =
    closes === null ? null : Math.min(JOB_OFFER_WINDOW_MINUTES * 60_000, Math.max(0, closes - now.getTime()));
  const clock =
    left === null
      ? null
      : `${Math.floor(left / 60_000)}:${String(Math.floor((left % 60_000) / 1_000)).padStart(2, '0')}`;
  return (
    <button
      type="button"
      className="pk-hero-line"
      aria-label={`See your choices: ${words}${clock ? `, ${clock} left` : ''}`}
      onClick={() =>
        document.getElementById('pk-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    >
      {open && <span className="pk-hero-dot" aria-hidden="true" />}
      <span>{words}</span>
      {clock && (
        <span className="pk-hero-clock" aria-hidden="true">
          {clock}
        </span>
      )}
      <ChevronDown size={15} strokeWidth={2.6} aria-hidden="true" />
    </button>
  );
}
