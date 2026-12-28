import { BandFrame } from '@handy-os/ui';
import './handyman.css';
import { Buttons, Chips, Fields } from './parts';
import { HANDYMAN_TABS, type TodayScreenProps, type Visit } from './types';

const STATUS_EYEBROW: Record<Visit['status'], string> = {
  next: 'Next visit',
  'on-site': 'On site now',
  later: 'Later today',
  done: 'Done',
};

function VisitCard({ v }: { v: Visit }) {
  const open = v.status === 'next' || v.status === 'on-site';
  return (
    <article className={`bk-card r15h-card${open ? '' : ' r15h-line'}`} aria-label={v.title}>
      <div className="bk-eyebrow">{`${STATUS_EYEBROW[v.status]} · ${v.slot}`}</div>
      <h2 className="bk-title">{v.title}</h2>
      <p className="r15h-meta">{v.area}</p>
      {open ? (
        <>
          <Chips chips={v.chips} />
          <Fields o={v} label={v.title} />
          <Buttons actions={v.actions} />
        </>
      ) : null}
    </article>
  );
}

/** The handyman's Today tab: his visits in order, and what waits on him. No money is drawn. */
export function TodayScreen({ band, visits, waiting, emptyNote }: TodayScreenProps) {
  return (
    <div className="r15h-frame" data-screen="handyman-today">
      <BandFrame headline={band} tabs={{ tabs: HANDYMAN_TABS, active: 'Today' }}>
        <div className="r15h-stack">
          {visits.length === 0 ? (
            <section className="bk-card r15h-card" aria-label="Nothing booked">
              <div className="bk-eyebrow">Today</div>
              <h2 className="bk-title">Nothing booked</h2>
              <p className="r15h-meta">{emptyNote}</p>
            </section>
          ) : null}
          {visits.map((v) => (
            <VisitCard key={v.id} v={v} />
          ))}
          {waiting.length > 0 ? (
            <section className="bk-card r15h-card" aria-label="Waiting on you">
              <div className="bk-eyebrow">Waiting on you</div>
              <ul className="r15h-list">
                {waiting.map((w) => (
                  <li key={w.id} className="r15h-scope r15h-scope-warn">
                    <div>
                      <b>{w.title}</b>
                      <span>{w.line}</span>
                    </div>
                    <span className="r15h-go">Open ›</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </BandFrame>
    </div>
  );
}
