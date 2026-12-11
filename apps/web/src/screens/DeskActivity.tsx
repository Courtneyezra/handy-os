/**
 * What the desk did on its own, newest first: cases scoped, quotes drafted and sent, offers made,
 * bookings and chases, read from the event record through Ben's home (`deskHome`). Restored as it was
 * before the one-screen overview, at `/desk/activity`.
 */
import type { HomeDone, DeskHomeView } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { agoLabel } from '../lib/format';
import { PageTitle } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';
import { DONE_WORDS } from './activityRows';
import { DeskTabs } from './DeskTabs';
import './desk-home.css';

/** The done-for-you list shows this many before "See all". */
const DONE_SHOWN = 5;

/** The kinds that are the desk's own doing; the rest of the latest list is what others did. */
const DESK_KINDS: ReadonlySet<HomeDone['kind']> = new Set([
  'scoped',
  'quote_drafted',
  'quote_sent',
  'offered',
  'booked',
  'chased',
  'offer_card_closed',
  'notice_card_closed',
  'call_card_closed',
  'card_retired',
  'stop_honoured',
  'handoff_card_closed',
]);

function useHome() {
  return useRoute('deskHome', undefined, { refetchInterval: LIVE_REFRESH_MS });
}

function Block({
  id,
  title,
  count,
  children,
  className,
}: {
  id: string;
  title: string;
  count?: number;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className={`hs-stack ${className ?? ''}`.trim()}>
      <div className="hs-row">
        <h2 id={`${id}-h`} className="hs-ey">
          {title}
        </h2>
        {count !== undefined && <span className="hs-tiny hs-mut">{count}</span>}
      </div>
      {children}
    </section>
  );
}

function DoneForYou({ view, now }: { view: DeskHomeView; now: Date }) {
  const [all, setAll] = useState(false);
  // Every one of the desk's own doings is about a job.
  const done = view.done.filter(
    (item): item is HomeDone & { jobId: string } => DESK_KINDS.has(item.kind) && item.jobId !== null,
  );
  const shown = all ? done : done.slice(0, DONE_SHOWN);
  return (
    <Block id="dh-done" title="Done for you" count={done.length}>
      {done.length === 0 ? (
        <p className="hs-tiny hs-mut">Nothing done for you yet.</p>
      ) : (
        <ul className="dh-list dh-done">
          {shown.map((item) => (
            <li key={item.id}>
              <Link href={`/jobs/${item.jobId}`} className="dh-link">
                <b>{DONE_WORDS[item.kind](item.handymanName, item.sure)}</b>
                <span>
                  {item.title}
                  {item.district ? ` · ${item.district}` : ''}
                </span>
                <span className="hs-tiny hs-mut">{agoLabel(new Date(item.at), now)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {done.length > DONE_SHOWN && (
        <div>
          <Button variant="ghost" block={false} onClick={() => setAll(!all)} aria-expanded={all}>
            {all ? 'Show fewer' : 'See all'}
          </Button>
        </div>
      )}
    </Block>
  );
}

export function DeskActivity() {
  const home = useHome();
  const now = useNow();
  if (home.isPending) return <Loading label="Loading the activity" />;
  if (!home.data) return <Failed what="the activity" onRetry={() => void home.refetch()} />;
  return (
    <div className="hs-stack hs-span dh">
      <DeskTabs />
      <PageTitle title="Activity" about="What the desk did on its own." />
      <DoneForYou view={home.data} now={now} />
    </div>
  );
}
