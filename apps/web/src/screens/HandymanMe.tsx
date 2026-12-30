/**
 * Me: the few things that are his to set or look up, one tap from the bar. His pay for the week in
 * three cards at the top, and his diary for this week and next. Sign out sits beside the title. His
 * standing week is a tap on the arrow of his diary.
 */
import { OutlineIcon } from '@handy-os/ui';
import { Link } from 'wouter';
import { formatPence } from '@handy-os/domain';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { ukDayOf } from '../quote/format';
import { weekGlance } from './WeekStrip';
import { MyDiary } from './MyDiary';
import { HandymanGasCard } from './HandymanGasCard';
import { unansweredCount } from './HandymanAbilities';

/** The way in to "What I can do", asking for the answers while any is missing. */
function AbilitiesLink() {
  const view = useRoute('handymanAbilities', undefined);
  if (!view.data) return null;
  const left = unansweredCount(view.data);
  return (
    <Link href="/what-i-can-do" className="hs-card hs-stack">
      <b>What I can do</b>
      <small>{left ? `Tell Handy what you can do: ${left} left to answer` : 'Your answers'}</small>
    </Link>
  );
}

/**
 * His pay at the top of Me (the founder, 24 Nov 2026): one wallet card holding three figures for this
 * week, and a tap on it opens his pay in full. His pay only: what has been paid, what is owed, and what the
 * work booked this week will pay. A job counts in the week its first booked day falls in.
 */
function PayCards() {
  const work = useRoute('handymanWork', undefined, { refetchInterval: LIVE_REFRESH_MS });
  if (!work.data) return null;
  const { booked, verifying = [], completed = [], visits = [] } = work.data;
  const glance = weekGlance(ukDayOf(new Date()), booked, [...verifying, ...completed], visits);
  const cards = [
    { cap: 'Paid', pence: glance.paidPence },
    { cap: 'Owed', pence: glance.owedPence },
    { cap: 'Booked', pence: glance.bookedPence },
  ];
  return (
    <Link href="/statements" className="hs-wallet" aria-label="My pay">
      <span className="hs-wallet-head">
        <span className="hs-extra-icon" aria-hidden="true">
          <OutlineIcon>
            <path d="M3 7.500A2.500 2.500 0 0 1 5.500 5H18v3M3 7.500V17a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2H5.500A2.500 2.500 0 0 1 3 7.500zM16.500 13.500h.01" />
          </OutlineIcon>
        </span>
        <b>My pay</b>
        <small>this week</small>
        <OutlineIcon>
          <path d="M9 6l6 6-6 6" />
        </OutlineIcon>
      </span>
      <span className="hs-wallet-row">
        {cards.map((card) => (
          <span key={card.cap} className={card.pence > 0 ? 'has' : undefined}>
            <small>{card.cap}</small>
            <b>{formatPence(card.pence)}</b>
          </span>
        ))}
      </span>
    </Link>
  );
}

/**
 * How Handy gives jobs out, once the day packer is on (HAO-876): offers, never orders, and what a
 * late hand-back costs. Nothing shows while jobs are given out as before.
 */
const STRATEGY_RULE: Record<string, string> = {
  full_days: 'a day you already work nearby, then a day it fills, then the least driving.',
  short_drives: 'the least added driving, then a day you already work nearby.',
  soonest: 'the earliest day, then a day you already work nearby.',
  fair_share: 'whoever has gone longest without a job, then a day you already work nearby.',
  as_built: 'the nearest handyman who is free.',
};

/** The hand-back time as he reads it: an hour, 90 minutes, two hours. */
function handBackWords(minutes: number): string {
  if (minutes === 60) return 'hour';
  if (minutes % 60 === 0) return `${minutes / 60} hours`;
  return `${minutes} minutes`;
}

function JobGuide() {
  const work = useRoute('handymanWork', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const guide = work.data?.jobGuide;
  if (!guide) return null;
  return (
    <details className="hs-card hs-stack" aria-label="How jobs are given out">
      <summary>
        <b>How jobs are given out</b>
      </summary>
      <p>
        Handy offers you a job; it never orders you to take it. You may hand a booked job back with no reason
        in the {handBackWords(guide.handBackMinutes)} after a payment books it for you, or after Handy moves a
        job to you because another handyman is off sick. A rule that lifts a small lone visit to £75 is
        planned and is not in force yet.
      </p>
      <p>
        When more than one of you could take a job, Handy offers it first to the one it suits best by this
        rule: {STRATEGY_RULE[guide.strategy]}
        {guide.headStartMinutes > 0
          ? ` That handyman hears about a job on the Feed ${guide.headStartMinutes} minutes before the others.`
          : ''}{' '}
        Among handymen whose day fits the job equally well, the one who last worked at the home comes first.
      </p>
      <p>
        {guide.lateHandback === 'last_in_line'
          ? `Handing a job back inside 48 hours of the visit, other than within the free ${handBackWords(guide.handBackMinutes)} you get when a booking is made for you, puts you last in line for new jobs for 7 days. You can still book and claim jobs.`
          : `Handing a job back inside 48 hours of the visit, other than within the free ${handBackWords(guide.handBackMinutes)} you get when a booking is made for you, bars you from claiming new jobs for 7 days.`}
      </p>
    </details>
  );
}

export function HandymanMe({
  partyId,
  days,
  onSignOut,
}: {
  partyId: string;
  /** Whether he keeps his own diary: the diary panel is his then. */
  days: boolean;
  onSignOut: () => void;
}) {
  return (
    <div className="hs-stack">
      <header className="hs-me-head">
        <h1 className="hs-big">Me</h1>
        <button type="button" onClick={onSignOut}>
          Sign out
        </button>
      </header>
      <PayCards />
      <AbilitiesLink />
      <JobGuide />
      {days && <MyDiary partyId={partyId} />}
      <HandymanGasCard />
    </div>
  );
}
