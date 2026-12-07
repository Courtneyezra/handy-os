/**
 * The middle of Today: one card at a time on a pile, or this morning's brief when none is up.
 *
 * The card pile, its pager and the brief's ring are adapted from Infinitary
 * (src/renderer/src/features/stage). Copyright (c) 2026 Infinitary Labs, Inc. MIT License:
 * apps/web/public/third-party-notices.txt.
 */
import type { DeskBriefView } from '@handy-os/contracts';
import { OutlineIcon } from '@handy-os/ui';
import type { ReactNode } from 'react';
import { useRoute } from '../api/hooks';
import { longDateLabel, plural } from '../lib/format';

/** How much of the work moves without Ben: the ember arc is what waits on him. */
function HealthRing({ needsYou, runningFine }: { needsYou: number; runningFine: number }) {
  const total = needsYou + runningFine;
  const share = total === 0 ? 1 : runningFine / total;
  const r = 44;
  const round = 2 * Math.PI * r;
  const percent = Math.round(share * 100);
  return (
    <svg
      className="hb-ring"
      viewBox="0 0 100 100"
      role="img"
      aria-label={`${percent}% of the work is running without you`}
    >
      <circle className="hb-ring-need" cx="50" cy="50" r={r} />
      <circle
        className="hb-ring-fine"
        cx="50"
        cy="50"
        r={r}
        strokeDasharray={`${share * round} ${round}`}
        transform="rotate(-90 50 50)"
      />
      <text x="50" y="51" textAnchor="middle" dominantBaseline="central">
        {`${percent}%`}
      </text>
    </svg>
  );
}

/** The morning in a couple of plain sentences, the way a colleague would say it. */
function casualBrief(view: DeskBriefView): string[] {
  const { enquiries, waiting } = view.overnight;
  const night =
    enquiries === 0
      ? 'Quiet night, nothing new came in.'
      : waiting === 0
        ? `${plural(enquiries, 'new enquiry', 'new enquiries')} overnight, all handled.`
        : `${plural(enquiries, 'new enquiry', 'new enquiries')} overnight, ${waiting} waiting on you.`;
  const jobs =
    view.today.jobs === 0
      ? 'No jobs on today.'
      : view.today.everyOneHasAHandyman
        ? `${plural(view.today.jobs, 'job')} on today, all covered.`
        : `${plural(view.today.jobs, 'job')} on today and not all of them have a handyman yet.`;
  const homes = view.today.homeVisits ? [`${plural(view.today.homeVisits, 'home visit')} booked today.`] : [];
  const you =
    view.needsYou === 0
      ? 'Nothing needs you right now.'
      : `${plural(view.needsYou, 'thing')} could do with you when you are ready.`;
  return [night, jobs, ...homes, you];
}

/** Figures set in mono, so a count reads at a glance. */
const withFigures = (sentence: string) =>
  sentence.split(/(\d+)/).map((part, index) => (index % 2 ? <b key={index}>{part}</b> : part));

/** This morning's brief, on the stage whenever no card is up: the desk's own words, then its figures. */
export function Brief({ now }: { now: Date }) {
  const brief = useRoute('deskBrief');
  const me = useRoute('me');
  const view = brief.data;
  const firstName = me.data?.displayName.split(' ')[0];
  // The agent's own note wins over the set phrasing when the server sends one. Read loosely: the
  // contract has no `note` field.
  const note = (view as { note?: { greeting: string; sentences: readonly string[] } } | undefined)?.note;
  return (
    <section aria-label="This morning's brief" className="hb-brief">
      {view?.available && (
        <>
          <HealthRing needsYou={view.needsYou} runningFine={view.runningFine} />
          <p className="hb-label">{`Running without you · ${view.runningFine} of ${view.needsYou + view.runningFine}`}</p>
          <h2>{note?.greeting ?? `Morning${firstName ? `, ${firstName}` : ''}`}</h2>
          <p className="hb-says">
            {(note?.sentences ?? casualBrief(view)).map((sentence) => (
              <span key={sentence}>{withFigures(sentence)} </span>
            ))}
          </p>
          <ul className="hb-stats">
            <li className={view.needsYou > 0 ? 'hb-hot' : undefined}>
              {withFigures(`${view.needsYou} ${view.needsYou === 1 ? 'needs' : 'need'} you`)}
            </li>
            <li>
              {withFigures(
                `${view.overnight.enquiries} new overnight: ${view.overnight.scoped} scoped, ${view.overnight.waiting} waiting for you`,
              )}
            </li>
            <li className={view.today.jobs > 0 && !view.today.everyOneHasAHandyman ? 'hb-hot' : undefined}>
              {withFigures(`${view.today.jobs} ${view.today.jobs === 1 ? 'job' : 'jobs'} today`)}
              {view.today.jobs === 0
                ? ''
                : view.today.everyOneHasAHandyman
                  ? ', every one has a handyman'
                  : ', not every one has a handyman'}
            </li>
            {view.today.homeVisits ? (
              <li>{withFigures(`${plural(view.today.homeVisits, 'home visit')} today`)}</li>
            ) : null}
          </ul>
        </>
      )}
      {view && !view.available && <p className="hb-says">Today's brief arrives at 8am.</p>}
      <p className="hb-date">{longDateLabel(now)}</p>
    </section>
  );
}

const ARROWS = { '-1': <path d="m15 18-6-6 6-6" />, '1': <path d="m9 18 6-6-6-6" /> } as const;

function Pager({
  at,
  count,
  unseen,
  onStep,
  onNew,
}: {
  at: number;
  count: number;
  unseen: number;
  onStep: (by: 1 | -1) => void;
  onNew: () => void;
}) {
  const arrow = (by: 1 | -1, label: string) => (
    <button
      type="button"
      className="hb-icon"
      aria-label={label}
      disabled={count < 2}
      onClick={() => onStep(by)}
    >
      <OutlineIcon>{ARROWS[`${by}`]}</OutlineIcon>
      {by === 1 && unseen > 0 && <span className="hb-newdot" aria-hidden="true" />}
    </button>
  );
  return (
    <div className="hb-pager" role="group" aria-label="Cards">
      {arrow(-1, 'Previous card')}
      <span className="hb-mono" aria-live="polite">{`${at + 1} / ${count}`}</span>
      {arrow(1, 'Next card')}
      {unseen > 0 && (
        <button type="button" className="hb-new" onClick={onNew}>
          {`${unseen} new`}
        </button>
      )}
    </div>
  );
}

/** The card in front, the edges of the ones behind it, and the arrows that go round them. */
export function Pile({
  at,
  count,
  unseen,
  onStep,
  onNew,
  children,
}: {
  at: number;
  count: number;
  unseen: number;
  onStep: (by: 1 | -1) => void;
  onNew: () => void;
  children: ReactNode;
}) {
  return (
    <div className="hb-pile">
      <div className="hb-pile-cards">
        {count > 2 && <span className="hb-peek hb-peek-2" aria-hidden="true" />}
        {count > 1 && <span className="hb-peek hb-peek-1" aria-hidden="true" />}
        {children}
      </div>
      {(count > 1 || unseen > 0) && (
        <Pager at={at} count={count} unseen={unseen} onStep={onStep} onNew={onNew} />
      )}
    </div>
  );
}
